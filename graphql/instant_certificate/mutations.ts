import { Arg, Authorized, Ctx, Int, Mutation, Resolver } from 'type-graphql';
import * as GraphQLModel from '../generated/models';
import { Role } from '../authorizations';
import { createInstantCertificate } from '../../common/certificate';
import { GraphQLContext } from '../context';
import { getSessionStudent } from '../authentication';
import { addFile, getFileURL } from '../files';
import { getLogger } from '../../common/logger/logger';
import moment from 'moment';
import { prisma } from '../../common/prisma';
import { ClientError } from '../../common/util/error';
import { instant_certificate_manual_entry_type as ManualEntryType } from '../generated';

const logger = getLogger('MutateInstantCertificateResolver');

type ManualEntryData = { type: `${ManualEntryType}`; duration: number; appointmentsCount: number; reason: string };

function validateManualEntry({ type, duration, appointmentsCount, reason }: ManualEntryData) {
    if (duration <= 0) {
        throw new ClientError('INVALID_DURATION', 'The duration must be positive');
    }
    if (appointmentsCount < 0) {
        throw new ClientError('INVALID_APPOINTMENTS_COUNT', 'The number of appointments cannot be negative');
    }
    if (appointmentsCount > 0 && type !== ManualEntryType.match) {
        throw new ClientError('INVALID_APPOINTMENTS_COUNT', 'Appointments can only be added for match entries');
    }
    if (!reason.trim()) {
        throw new ClientError('MISSING_REASON', 'A reason is required');
    }
}
@Resolver((of) => GraphQLModel.Instant_certificate)
export class MutateInstantCertificateResolver {
    @Mutation((returns) => String)
    @Authorized(Role.STUDENT)
    async instantCertificateCreate(
        @Ctx() context: GraphQLContext,
        @Arg('lang') lang: string,
        @Arg('hasCompletedTraining') hasCompletedTraining: boolean
    ): Promise<string> {
        const student = await getSessionStudent(context);

        if (lang !== 'de' && lang !== 'en') {
            throw new Error('Unsupported language');
        }
        const { pdf, certificate } = await createInstantCertificate(student, lang, hasCompletedTraining);
        logger.info(`InstantCertificate(${certificate.id}) created for Student(${student.id})`);
        const file = addFile({
            buffer: pdf,
            mimetype: 'application/pdf',
            originalname: `${moment().format('YYYYMMDD')}_${certificate.isInternship ? 'Praktikumsbescheinigung' : 'Ehrenamtsbescheinigung'}_Lern-Fair.pdf`,
            size: pdf.length,
        });
        return getFileURL(file);
    }

    @Mutation((returns) => GraphQLModel.Instant_certificate_manual_entry, {
        description:
            'Adds activity that was not tracked on the platform to all future instant certificates of the student. The duration is not rounded and does not count towards any bonus',
    })
    @Authorized(Role.ADMIN)
    async instantCertificateManualEntryAdd(
        @Ctx() context: GraphQLContext,
        @Arg('studentId', (_type) => Int) studentId: number,
        @Arg('type', (_type) => ManualEntryType) type: ManualEntryType,
        @Arg('duration', (_type) => Int, { description: 'Duration in minutes' }) duration: number,
        @Arg('reason') reason: string,
        @Arg('appointmentsCount', (_type) => Int, {
            nullable: true,
            description: 'Number of appointments the entry corresponds to, only for type match',
        })
        appointmentsCount = 0
    ) {
        validateManualEntry({ type, duration, appointmentsCount, reason });

        await prisma.student.findUniqueOrThrow({ where: { id: studentId } });
        const entry = await prisma.instant_certificate_manual_entry.create({
            data: { studentId, type, duration, appointmentsCount, reason: reason.trim(), createdBy: context.user.userID },
        });

        logger.info(
            `${context.user.userID} added a manual ${type} entry of ${duration} minutes and ${appointmentsCount} appointments for Student(${studentId}) to instant certificates`,
            { reason }
        );
        return entry;
    }

    @Mutation((returns) => GraphQLModel.Instant_certificate_manual_entry, {
        description: 'Updates a manual entry. Only the given fields are changed, and the result must be valid as a whole',
    })
    @Authorized(Role.ADMIN)
    async instantCertificateManualEntryUpdate(
        @Ctx() context: GraphQLContext,
        @Arg('id', (_type) => Int) id: number,
        @Arg('type', (_type) => ManualEntryType, { nullable: true }) type?: ManualEntryType,
        @Arg('duration', (_type) => Int, { nullable: true, description: 'Duration in minutes' }) duration?: number,
        @Arg('appointmentsCount', (_type) => Int, { nullable: true }) appointmentsCount?: number,
        @Arg('reason', { nullable: true }) reason?: string
    ) {
        const previous = await prisma.instant_certificate_manual_entry.findUniqueOrThrow({ where: { id } });

        const updated: ManualEntryData = {
            type: type ?? previous.type,
            duration: duration ?? previous.duration,
            appointmentsCount: appointmentsCount ?? previous.appointmentsCount,
            reason: (reason ?? previous.reason).trim(),
        };
        validateManualEntry(updated);

        const entry = await prisma.instant_certificate_manual_entry.update({ where: { id }, data: updated });

        logger.info(
            `${context.user.userID} updated the manual entry ${id} for Student(${entry.studentId}) from ` +
                `${previous.type} / ${previous.duration} minutes / ${previous.appointmentsCount} appointments to ` +
                `${entry.type} / ${entry.duration} minutes / ${entry.appointmentsCount} appointments`,
            { previousReason: previous.reason, reason: entry.reason }
        );
        return entry;
    }

    @Mutation((returns) => Boolean)
    @Authorized(Role.ADMIN)
    async instantCertificateManualEntryRemove(@Ctx() context: GraphQLContext, @Arg('id', (_type) => Int) id: number) {
        const entry = await prisma.instant_certificate_manual_entry.delete({ where: { id } });

        logger.info(
            `${context.user.userID} removed the manual ${entry.type} entry of ${entry.duration} minutes and ${entry.appointmentsCount} appointments for Student(${entry.studentId}) from instant certificates`,
            { reason: entry.reason }
        );
        return true;
    }
}
