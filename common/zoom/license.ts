import moment from 'moment';
import { student as Student } from '@prisma/client';
import { prisma } from '../prisma';
import { getLogger } from '../logger/logger';
import { userForStudent } from '../user';
import { deleteZoomUser } from './user';
import { isZoomFeatureActive } from './util';

const logger = getLogger('ZoomLicense');

// Students keep their Zoom license for this long after their last appointment
export const ZOOM_LICENSE_GRACE_PERIOD_DAYS = 30;
// Students who have not logged in for this long lose their license, even if they have an aktiv match
export const ZOOM_LICENSE_INACTIVITY_MONTHS = 3;

const CHUNK_SIZE = 100;

const isCleanupDryRun = () => process.env.ZOOM_LICENSE_CLEANUP_DRY_RUN !== 'false';

function isInactive(student: Pick<Student, 'lastLogin'>) {
    if (!student.lastLogin) {
        return false;
    }

    return student.lastLogin < moment().subtract(ZOOM_LICENSE_INACTIVITY_MONTHS, 'months').toDate();
}

async function hasUpcomingOrganizedAppointments(student: Pick<Student, 'id'>) {
    const upcomingAppointments = await prisma.lecture.count({
        where: { organizerIds: { has: userForStudent(student as Student).userID }, isCanceled: false, start: { gte: new Date() } },
    });

    return upcomingAppointments > 0;
}

// A student still needs their license while they have an active match,
// or are organizers of an appointment that is upcoming or within the grace period.
// Inactive students only keep it if they have a future appointment as organizers
export async function canRemoveZoomLicense(student: Pick<Student, 'id' | 'lastLogin'>) {
    if (isInactive(student)) {
        return !(await hasUpcomingOrganizedAppointments(student));
    }

    const cutoff = moment().subtract(ZOOM_LICENSE_GRACE_PERIOD_DAYS, 'days').toDate();

    const openMatches = await prisma.match.count({
        where: { studentId: student.id, dissolved: false },
    });
    if (openMatches > 0) {
        return false;
    }

    const recentOrganizedAppointments = await prisma.lecture.count({
        where: { organizerIds: { has: userForStudent(student as Student).userID }, start: { gte: cutoff } },
    });
    if (recentOrganizedAppointments > 0) {
        return false;
    }

    const recentInstructedSubcourses = await prisma.subcourse.count({
        where: {
            subcourse_instructors_student: { some: { studentId: student.id } },
            lecture: { some: { start: { gte: cutoff } } },
        },
    });

    return recentInstructedSubcourses === 0;
}

export async function freeUnusedZoomLicenses() {
    if (!isZoomFeatureActive()) {
        logger.info(`Zoom is not active, skipping license cleanup`);
        return;
    }

    const dryRun = isCleanupDryRun();

    let total = 0;
    let freed = 0;
    let failed = 0;

    const getChunk = (lastId: number) =>
        prisma.student.findMany({
            where: { zoomUserId: { not: null }, id: { gt: lastId } },
            select: { id: true, zoomUserId: true, lastLogin: true },
            orderBy: { id: 'asc' },
            take: CHUNK_SIZE,
        });

    let licensedStudents = await getChunk(0);
    while (licensedStudents.length > 0) {
        total += licensedStudents.length;

        for (const student of licensedStudents) {
            try {
                if (!(await canRemoveZoomLicense(student))) {
                    continue;
                }

                if (dryRun) {
                    logger.info(`[DRY RUN] Would free Zoom license of Student(${student.id})`);
                } else {
                    await deleteZoomUser(student);
                }
                freed += 1;
            } catch (error) {
                failed += 1;
                logger.error(`Failed to free Zoom license of Student(${student.id})`, error);
            }
        }

        licensedStudents = await getChunk(licensedStudents[licensedStudents.length - 1].id);
    }

    logger.info(`${dryRun ? '[DRY RUN] Would have freed' : 'Freed'} ${freed} of ${total} Zoom licenses (${failed} failed)`);
}
