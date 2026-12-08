import {
    Student,
    Participation_certificate as ParticipationCertificate,
    Match,
    Certificate_of_conduct as CertificateOfConduct,
    Screening,
    Admin_user_flag as AdminUserFlag,
    Instructor_screening as InstructorScreening,
    Subcourse,
    Course,
    StudentWhereInput,
    Internship,
    Instant_certificate_manual_entry as InstantCertificateManualEntry,
} from '../generated';
import { Arg, Authorized, Ctx, Field, FieldResolver, Int, ObjectType, Query, Resolver, Root } from 'type-graphql';
import { prisma } from '../../common/prisma';
import { ImpliesRoleOnResult, Role } from '../authorizations';
import { LimitedQuery, LimitEstimated } from '../complexity';
import { Subject, SubjectStatsForStudents } from '../types/subject';
import { parseSubjectString } from '../../common/util/subjectsutils';
import { Decision } from '../types/reason';
import { canStudentRequestMatch } from '../../common/match/request';
import { UserType } from '../types/user';
import { userForStudent } from '../../common/user';
import { strictUserSearch, userSearch } from '../../common/user/search';
import { Instructor } from '../types/instructor';
import { GraphQLContext } from '../context';
import { predictedHookActionDate } from '../../common/notification';
import { excludeCancelledSubcourses, excludePastSubcourses, instructedBy, isMentoredBy } from '../../common/courses/filters';
import { Prisma } from '@prisma/client';
import assert from 'assert';
import { isSessionStudent } from '../authentication';
import { subcourseSearch } from '../../common/courses/search';
import * as CertificateOfConductCommon from '../../common/certificate-of-conduct/certificateOfConduct';
import { addFile, getFileURL } from '../files';
import { createInstantCertificate } from '../../common/certificate';
import { getLogger } from '../../common/logger/logger';
import { getPupils, pools } from '../../common/match/pool';
import { gradeAsInt } from '../../common/util/gradestrings';
import { testStudentSubjectsHistory } from '../../utils/test-data';
import { isDev } from '../../common/util/environment';
import { normalizeStudentLastName } from '../../common/student';

@ObjectType()
export class AppointmentStats {
    @Field()
    plannedAppointments: number;

    @Field((type) => Int)
    successfulAppointments: number;
}

const logger = getLogger('ExtendFieldsStudentResolver');
@Resolver((of) => Student)
export class ExtendFieldsStudentResolver {
    @Query((returns) => Student, { nullable: true })
    @Authorized(Role.STUDENT_SCREENER)
    async student(@Arg('studentId', (type) => Int) studentId: number) {
        return await prisma.student.findFirst({
            where: {
                id: studentId,
            },
        });
    }

    @Query((returns) => [Instructor])
    @Authorized(Role.INSTRUCTOR, Role.COURSE_SCREENER, Role.ADMIN)
    @LimitedQuery()
    async otherInstructors(
        @Ctx() context: GraphQLContext,
        @Arg('search') search: string,
        @Arg('take', (type) => Int) take: number,
        @Arg('skip', (type) => Int) skip: number
    ): Promise<Instructor[]> {
        const query: StudentWhereInput = {
            isInstructor: { equals: true },
            active: { equals: true },
            verifiedAt: { not: null },
            instructor_screening: { is: { status: { equals: 'success' } } },
        };

        if (context.user.studentId) {
            query.id = { not: { equals: context.user.studentId } };
        }

        const instructors = await prisma.student.findMany({
            where: { AND: [query, strictUserSearch(search)] },
            take,
            skip,
            select: { firstname: true, lastname: true, aboutMe: true, id: true },
        });
        return instructors.map((it) => ({ ...it, lastname: normalizeStudentLastName(it, context) }));
    }

    @FieldResolver((type) => String)
    @Authorized(Role.UNAUTHENTICATED)
    lastname(@Root() student: Required<Student>, @Ctx() context: GraphQLContext) {
        return normalizeStudentLastName(student, context);
    }

    @FieldResolver((type) => UserType)
    @Authorized(Role.ADMIN, Role.OWNER, Role.STUDENT_SCREENER)
    user(@Root() student: Required<Student>) {
        return userForStudent(student);
    }

    @FieldResolver((type) => [ParticipationCertificate])
    @Authorized(Role.ADMIN, Role.OWNER)
    async participationCertificates(@Root() student: Required<Student>) {
        return await prisma.participation_certificate.findMany({
            where: { studentId: student.id },
        });
    }

    @FieldResolver((type) => [Match])
    @Authorized(Role.ADMIN, Role.OWNER, Role.SCREENER)
    @LimitEstimated(10)
    @ImpliesRoleOnResult(Role.OWNER, /* if we are */ Role.OWNER)
    async matches(@Root() student: Required<Student>) {
        return await prisma.match.findMany({
            where: { studentId: student.id },
        });
    }

    @FieldResolver((type) => [Subject])
    @Authorized(Role.USER, Role.ADMIN, Role.SCREENER)
    subjectsFormatted(@Root() student: Required<Student>) {
        return parseSubjectString(student.subjects);
    }

    @FieldResolver((type) => Decision)
    @Authorized(Role.ADMIN, Role.OWNER)
    async canRequestMatch(@Root() student: Required<Student>) {
        return await canStudentRequestMatch(student);
    }

    @FieldResolver((type) => Decision)
    @Authorized(Role.ADMIN, Role.OWNER)
    async canCreateCourse(@Root() student: Required<Student>): Promise<Decision> {
        if (!student.isInstructor) {
            return { allowed: false, reason: 'not-instructor' };
        }

        const wasInstructorScreened = (await prisma.instructor_screening.count({ where: { studentId: student.id, status: 'success' } })) > 0;
        if (!wasInstructorScreened) {
            return { allowed: false, reason: 'not-screened' };
        }

        return { allowed: true };
    }

    // eslint-disable-next-line camelcase
    @FieldResolver((type) => CertificateOfConduct, { nullable: true })
    @Authorized(Role.ADMIN, Role.OWNER, Role.STUDENT_SCREENER)
    @LimitEstimated(1)
    async certificateOfConduct(@Root() student: Student) {
        return await prisma.certificate_of_conduct.findUnique({
            where: {
                studentId: student.id,
            },
        });
    }

    // Date when a student will be deactivated as they have not handed in a valid certificate of conduct
    @FieldResolver((type) => Date, { nullable: true })
    @Authorized(Role.ADMIN, Role.OWNER, Role.SCREENER)
    async certificateOfConductDeactivationDate(@Root() student: Required<Student>) {
        return await predictedHookActionDate('coc_reminder', 'deactivate-student', userForStudent(student));
    }

    @FieldResolver((type) => Boolean)
    @Authorized(Role.SCREENER, Role.ADMIN, Role.OWNER)
    async certificateOfConductPresent(@Root() studentId: number) {
        return await CertificateOfConductCommon.checkExistence(studentId);
    }

    @FieldResolver((type) => [Screening])
    @Authorized(Role.ADMIN, Role.OWNER, Role.SCREENER)
    async tutorScreenings(@Root() student: Student) {
        return await prisma.screening.findMany({
            where: { studentId: student.id },
        });
    }

    @FieldResolver((type) => [InstructorScreening])
    @Authorized(Role.ADMIN, Role.OWNER, Role.SCREENER)
    async instructorScreenings(@Root() student: Student) {
        return await prisma.instructor_screening.findMany({
            where: { studentId: student.id },
        });
    }

    @LimitEstimated(10)
    @Authorized(Role.ADMIN, Role.OWNER, Role.SUBCOURSE_MENTOR)
    @FieldResolver((type) => [Subcourse])
    @ImpliesRoleOnResult(Role.SUBCOURSE_MENTOR, Role.OWNER)
    async subcoursesMentoring(
        @Root() student: Required<Student>,
        @Arg('excludePast', { nullable: true }) excludePast?: boolean,
        @Arg('excludeCancelled', { nullable: true }) excludeCancelled?: boolean,
        @Arg('search', { nullable: true }) search?: string
    ) {
        const filters: Prisma.subcourseWhereInput[] = [isMentoredBy(student)];

        if (excludePast) {
            filters.push(excludePastSubcourses());
        }

        if (excludeCancelled) {
            filters.push(excludeCancelledSubcourses());
        }

        if (search) {
            filters.push(await subcourseSearch(search));
        }

        return await prisma.subcourse.findMany({ where: { AND: filters } });
    }

    @FieldResolver((type) => [Subcourse])
    @Authorized(Role.ADMIN, Role.OWNER, Role.SCREENER)
    @LimitEstimated(10)
    @ImpliesRoleOnResult(Role.OWNER, /* if we are */ Role.OWNER)
    async subcoursesInstructing(
        @Root() student: Required<Student>,
        @Arg('excludePast', { nullable: true }) excludePast?: boolean,
        @Arg('excludeCancelled', { nullable: true }) excludeCancelled?: boolean,
        @Arg('search', { nullable: true }) search?: string
    ) {
        const filters: Prisma.subcourseWhereInput[] = [instructedBy(student)];

        if (excludePast) {
            filters.push(excludePastSubcourses());
        }

        if (excludeCancelled) {
            filters.push(excludeCancelledSubcourses());
        }

        if (search) {
            filters.push(await subcourseSearch(search));
        }

        return await prisma.subcourse.findMany({ where: { AND: filters } });
    }

    @FieldResolver((type) => [Course])
    @Authorized(Role.ADMIN, Role.OWNER, Role.SCREENER)
    @LimitEstimated(10)
    @ImpliesRoleOnResult(Role.OWNER, /* if we are */ Role.OWNER)
    async coursesInstructing(@Root() student: Student) {
        return await prisma.course.findMany({ where: { course_instructors_student: { some: { studentId: student.id } } } });
    }

    @FieldResolver((type) => Int)
    @Authorized(Role.ADMIN, Role.OWNER)
    async totalLecturesOrganized(@Root() student: Required<Student>) {
        return await prisma.lecture.count({ where: { organizerIds: { has: userForStudent(student).userID } } });
    }

    @Query((returns) => [Student])
    @Authorized(Role.ADMIN, Role.STUDENT_SCREENER)
    async studentsToBeScreened() {
        return await prisma.student.findMany({
            where: {
                active: true,
                OR: [
                    { isStudent: true, screening: { is: null } },
                    { isInstructor: true, instructor_screening: { is: null } },
                ],
            },
            take: 100,
        });
    }

    @FieldResolver((returns) => Boolean)
    @Authorized(Role.ADMIN, Role.STUDENT_SCREENER, Role.OWNER)
    isInternship(@Root() student: Student) {
        const COOPERATIONS_WITH_INTERNSHIPS = process.env.COOPERATIONS_WITH_INTERNSHIPS ? process.env.COOPERATIONS_WITH_INTERNSHIPS.split(',') : [];
        return student.cooperationID ? COOPERATIONS_WITH_INTERNSHIPS.includes(student.cooperationID.toString()) : false;
    }

    @FieldResolver((returns) => AppointmentStats)
    @Authorized(Role.ADMIN, Role.STUDENT_SCREENER, Role.OWNER)
    async matchesAppointmentStats(@Root() student: Student) {
        const lectures = await prisma.lecture.findMany({
            where: {
                match: { studentId: student.id },
            },
            select: {
                isCanceled: true,
                declinedBy: true,
                joinedBy: true,
            },
        });
        return {
            plannedAppointments: lectures.filter((l) => !l.isCanceled).length,
            successfulAppointments: lectures.filter((l) => !l.isCanceled && !l.declinedBy.length && l.joinedBy.length >= 2).length,
        };
    }

    @FieldResolver((returns) => AppointmentStats)
    @Authorized(Role.ADMIN, Role.STUDENT_SCREENER, Role.OWNER)
    async groupAppointmentStats(@Root() student: Student) {
        const lectures = await prisma.lecture.findMany({
            where: {
                organizerIds: { has: `student/${student.id}` },
                appointmentType: 'group',
            },
            select: {
                isCanceled: true,
                declinedBy: true,
                joinedBy: true,
            },
        });
        return {
            plannedAppointments: lectures.filter((l) => !l.isCanceled).length,
            successfulAppointments: lectures.filter((l) => {
                const studentJoined = l.joinedBy.some((j) => j.startsWith(`student/${student.id}`));
                const atLeastOneOtherJoined = l.joinedBy.some((j) => !j.startsWith(`student/${student.id}`));
                return !l.isCanceled && studentJoined && atLeastOneOtherJoined;
            }).length,
        };
    }

    @FieldResolver((returns) => [AdminUserFlag])
    @Authorized(Role.ADMIN, Role.TRUSTED_SCREENER, Role.STUDENT_SCREENER)
    async adminUserFlags(@Root() student: Required<Student>) {
        return await prisma.admin_user_flag.findMany({ where: { userId: userForStudent(student).userID } });
    }

    @FieldResolver((returns) => [InstantCertificateManualEntry], {
        description: 'Entries for activity outside of the platform, added by admins to the instant certificates',
    })
    @Authorized(Role.ADMIN)
    async instantCertificateManualEntries(@Root() student: Required<Student>) {
        return await prisma.instant_certificate_manual_entry.findMany({ where: { studentId: student.id }, orderBy: { createdAt: 'desc' } });
    }

    @FieldResolver((returns) => Internship, { nullable: true })
    @Authorized(Role.ADMIN, Role.TRUSTED_SCREENER, Role.STUDENT_SCREENER)
    async internship(@Root() student: Required<Student>) {
        return await prisma.internship.findFirst({ where: { studentId: student.id } });
    }

    @Query((returns) => [Student])
    @Authorized(Role.ADMIN, Role.STUDENT_SCREENER)
    async cooperationStudentsToBeConfirmed() {
        return await prisma.student.findMany({
            where: {
                active: true,
                registrationSource: 'cooperation',
            },
            orderBy: { createdAt: 'asc' },
        });
    }

    @Query((returns) => Int)
    @Authorized(Role.ADMIN, Role.STUDENT_SCREENER)
    async cooperationStudentsToBeConfirmedCount() {
        return await prisma.student.count({
            where: {
                active: true,
                AND: [{ screening: { is: null } }, { instructor_screening: { is: null } }],
                registrationSource: 'cooperation',
            },
        });
    }

    @Query(() => [SubjectStatsForStudents])
    @Authorized(Role.ADMIN, Role.TUTOR, Role.STUDENT_SCREENER)
    async subjectsForStudents() {
        let result: { subject_name: string; mandatory_count: number; grades: string[]; historical_matches: number }[];
        if (isDev) {
            result = testStudentSubjectsHistory.map((e) => ({
                subject_name: e.subject_name,
                mandatory_count: e.mandatory_count,
                grades: e.grades,
                historical_matches: e.historical_matches,
            }));
        } else {
            result = (await prisma.$queryRaw`
            WITH valid_pupils AS (
                SELECT p.*
                FROM pupil p
                WHERE p."openMatchRequestCount" > 0
                AND p.active = TRUE
                AND p."isPupil" = TRUE
                AND p."registrationSource" != '5'
                AND EXISTS (
                    SELECT 1
                    FROM pupil_screening ps
                    WHERE ps."pupilId" = p.id
                        AND ps.status = '1'
                        AND ps.invalidated = FALSE
                )
            ),

            current_demand AS (
                SELECT
                    subject->>'name' AS subject_name,
                    COUNT(*) AS mandatory_count,
                    array_agg(vp.grade ORDER BY vp.grade) AS grades
                FROM valid_pupils vp
                CROSS JOIN LATERAL jsonb_array_elements(vp.subjects::jsonb) AS subject
                WHERE (subject->>'mandatory')::boolean
                GROUP BY subject->>'name'
            ),

            historical_demand AS (
                SELECT
                    subject->>'name' AS subject_name,
                    COUNT(*) AS historical_matches
                FROM "match" m
                CROSS JOIN LATERAL unnest(m."subjectsAtMatchingTime") AS subject
                WHERE (subject->>'mandatory')::boolean
                GROUP BY subject->>'name'
            )

            SELECT
                COALESCE(c.subject_name, h.subject_name) AS subject_name,
                COALESCE(c.mandatory_count, 0)::INT AS mandatory_count,
                COALESCE(c.grades, ARRAY[]::VARCHAR[]) AS grades,
                COALESCE(h.historical_matches, 0)::INT AS historical_matches
            FROM current_demand c
            FULL OUTER JOIN historical_demand h
                ON c.subject_name = h.subject_name
            ORDER BY
                (COALESCE(c.mandatory_count, 0) = 0),
                COALESCE(c.mandatory_count, 0) DESC,
                COALESCE(h.historical_matches, 0) DESC;
        `) as { subject_name: string; mandatory_count: number; grades: string[]; historical_matches: number }[];
        }

        const getDemand = (rank: number) => {
            if (rank <= 4) {
                return 0;
            }
            if (rank <= 10) {
                return 1;
            }
            return 2;
        };

        const sortedByHistoricalMatches = [...result].sort((a, b) => b.historical_matches - a.historical_matches);
        const demandBySubject = new Map(sortedByHistoricalMatches.map((e, index) => [e.subject_name, getDemand(index + 1)]));

        return result.map((e) => ({
            subject: e.subject_name,
            pupilsWaiting: e.mandatory_count,
            gradesAvailable: e.grades.map((g) => gradeAsInt(g)),
            demandRank: demandBySubject.get(e.subject_name)!,
        }));
    }
}
