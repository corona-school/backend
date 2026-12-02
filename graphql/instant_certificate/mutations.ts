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
import { instant_certificate_extra_hours_type as ExtraHoursType } from '../generated';

const logger = getLogger('MutateInstantCertificateResolver');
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

    @Mutation((returns) => GraphQLModel.Instant_certificate_extra_hours, {
        description:
            'Adds hours that were not tracked on the platform to all future instant certificates of the student. They are not rounded and do not count towards any bonus',
    })
    @Authorized(Role.ADMIN)
    async instantCertificateExtraHoursAdd(
        @Ctx() context: GraphQLContext,
        @Arg('studentId', (_type) => Int) studentId: number,
        @Arg('type', (_type) => ExtraHoursType) type: ExtraHoursType,
        @Arg('duration', (_type) => Int, { description: 'in minutes' }) duration: number,
        @Arg('reason') reason: string
    ) {
        if (duration <= 0) {
            throw new ClientError('INVALID_DURATION', 'The duration must be positive');
        }
        if (!reason.trim()) {
            throw new ClientError('MISSING_REASON', 'A reason is required');
        }

        await prisma.student.findUniqueOrThrow({ where: { id: studentId } });
        const extraHours = await prisma.instant_certificate_extra_hours.create({
            data: { studentId, type, duration, reason: reason.trim(), createdBy: context.user.userID },
        });

        logger.info(`${context.user.userID} added ${duration} minutes of ${type} hours for Student(${studentId}) to instant certificates`, { reason });
        return extraHours;
    }

    @Mutation((returns) => Boolean)
    @Authorized(Role.ADMIN)
    async instantCertificateExtraHoursRemove(@Ctx() context: GraphQLContext, @Arg('id', (_type) => Int) id: number) {
        const extraHours = await prisma.instant_certificate_extra_hours.delete({ where: { id } });

        logger.info(
            `${context.user.userID} removed ${extraHours.duration} minutes of ${extraHours.type} hours for Student(${extraHours.studentId}) from instant certificates`,
            { reason: extraHours.reason }
        );
        return true;
    }
}
