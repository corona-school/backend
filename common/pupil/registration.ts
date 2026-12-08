import { validateName } from '../../graphql/validators';
import { prisma } from '../prisma';
import { isEmailAvailable } from '../user/email';
import { v4 as uuidv4 } from 'uuid';
import * as Notification from '../notification';
import {
    pupil_state_enum as State,
    pupil as Pupil,
    pupil_registrationsource_enum as RegistrationSource,
    pupil_languages_enum as Language,
    pupil_learninggermansince_enum,
    school as School,
    pupil_schooltype_enum as SchoolType,
    Prisma,
    PrismaClient,
    pupil_email_owner_enum as PupilEmailOwner,
} from '@prisma/client';
import { logTransaction } from '../transactionlog/log';
import { PrerequisiteError, RedundantError } from '../util/error';
import { toPupilSubjectDatabaseFormat, Subject } from '../util/subjectsutils';
import { DISABLED_NEWSLETTER, ENABLED_NEWSLETTER } from '../notification/defaultPreferences';
import { userForPupil } from '../user';
import { CreateSchoolArgs, findOrCreateSchool } from '../school/create';
import { getLogger } from '../logger/logger';

export interface RegisterPupilData {
    firstname: string;
    lastname: string;
    emailOwner: PupilEmailOwner;
    email: string;
    newsletter: boolean;
    school?: CreateSchoolArgs;
    registrationSource: RegistrationSource;
    aboutMe: string;

    /* After registration, the user receives an email to verify their account.
       The user is redirected to this URL afterwards to continue with whatever they're registering for */
    redirectTo?: string;
    referredById?: string;
}

const logger = getLogger('pupilRegistration');

export async function registerPupil(data: RegisterPupilData, noEmail = false, prismaInstance: Prisma.TransactionClient | PrismaClient = prisma) {
    if (!(await isEmailAvailable(data.email))) {
        throw new PrerequisiteError(`Email is already used by another account`);
    }

    let school: School;
    try {
        school = await findOrCreateSchool(data.school);
    } catch (error) {
        logger.error('School was not found or could not be created', error);
    }

    const pupil = await prismaInstance.pupil.create({
        data: {
            emailOwner: data.emailOwner,
            email: data.email.toLowerCase(),
            firstname: validateName(data.firstname),
            lastname: validateName(data.lastname, { allowEmpty: true }),
            newsletter: data.newsletter,
            createdAt: new Date(),
            schooltype: data.school?.schooltype,
            state: data.school?.state,
            registrationSource: data.registrationSource,
            schoolId: school?.id,
            aboutMe: data.aboutMe,

            // Compatibility with legacy foreign keys
            wix_id: 'Z-' + uuidv4(),
            wix_creation_date: new Date(),

            // Every pupil can participate in courses
            isParticipant: true,
            // Every pupil is made a Tutee by registration.
            isPupil: true,

            // the ID of the referrer (type + id)
            referredById: data.referredById,

            // Pupils need to specifically request a match
            openMatchRequestCount: 0,

            notificationPreferences: data.newsletter ? ENABLED_NEWSLETTER : DISABLED_NEWSLETTER,
        },
    });

    if (!noEmail) {
        await Notification.actionTaken(userForPupil(pupil), 'pupil_registration_started', { redirectTo: data.redirectTo ?? '' });
    }

    await logTransaction('verificationRequets', userForPupil(pupil), {});

    return pupil;
}
