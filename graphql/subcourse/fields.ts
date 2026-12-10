import { course_coursestate_enum as CourseState, Prisma, subcourse, pupil_schooltype_enum } from '@prisma/client';
import { canCancel, canDeleteSubcourse, canEditSubcourse, canPublish } from '../../common/courses/states';
import { Arg, Args, ArgsType, Authorized, Ctx, Field, FieldResolver, Int, ObjectType, Query, Resolver, Root } from 'type-graphql';
import { canJoinSubcourse, couldJoinSubcourse, isParticipant, isMentor as isSubcourseMentor } from '../../common/courses/participants';
import { prisma } from '../../common/prisma';
import { getSessionPupil, getSessionStudent, isElevated, isSessionPupil, isSessionStudent } from '../authentication';
import { Role } from '../authorizations';
import { PublicCache } from '../cache';
import { LimitedQuery, LimitEstimated } from '../complexity';
import { GraphQLContext } from '../context';
import {
    Course,
    course_category_enum,
    course_coursestate_enum,
    course_subject_enum,
    Lecture,
    Pupil,
    Subcourse,
    subcourse_promotion_type_enum as SubcoursePromotionType,
} from '../generated';
import { Decision } from '../types/reason';
import { Instructor } from '../types/instructor';
import { canContactInstructors, canContactParticipants } from '../../common/courses/contact';
import { Deprecated } from '../util';
import { gradeAsInt } from '../../common/util/gradestrings';
import { subcourseSearch } from '../../common/courses/search';
import { GraphQLInt } from 'graphql';
import { getCourseCapacity, getSubcourseProspects } from '../../common/courses/util';
import { Chat, getChat } from '../chat/fields';
import { canPromoteSubcourse } from '../../common/courses/notifications';
import { getParticipants, normalizeLastName } from '../../common/pupil';
import { AppointmentRole } from '../../common/appointment/util';
import moment from 'moment';
import { normalizeStudentLastName } from '../../common/student';

@ObjectType()
class Participant {
    @Field((_type) => Int)
    id: number;
    @Field((_type) => String)
    firstname: string;
    @Field((_type) => String)
    lastname: string;
    @Field((_type) => String)
    grade: string;
    @Field((_type) => Int)
    gradeAsInt: number;
    @Field((_type) => pupil_schooltype_enum)
    schooltype: pupil_schooltype_enum;
    @Field((_type) => String)
    aboutMe: string;
}

@ObjectType()
// Inherits from Participant but additionally has a conversationId
class ProspectParticipant extends Participant {
    @Field((_type) => String)
    conversationId: string;
}

@ObjectType()
class OtherParticipant {
    @Field((_type) => Int)
    id: number;
    @Field((_type) => String)
    firstname: string;
    @Field((_type) => String)
    grade: string;
    @Field((_type) => Int)
    gradeAsInt: number;
    @Field((_type) => String)
    aboutMe: string;
}

export function IS_PUBLIC_SUBCOURSE(): Prisma.subcourseWhereInput {
    return {
        published: { equals: true },
        cancelled: { equals: false },
        course: {
            is: {
                courseState: { equals: CourseState.allowed },
            },
        },
        lecture: { some: { start: { gt: new Date() }, isCanceled: false } },
    };
}

@ArgsType()
class SubcourseFilters {
    @Field((_type) => String, { nullable: true })
    search?: string;

    @Field((_type) => [course_category_enum], { nullable: true })
    categories?: course_category_enum[];

    @Field((_type) => [course_subject_enum], { nullable: true })
    subjects?: course_subject_enum[];

    @Field((_type) => Int, { nullable: true })
    grade?: number;

    @Field((_type) => Boolean, { nullable: true })
    onlyKnown?: boolean;
}

@ObjectType()
class SubjectCount {
    @Field((_type) => course_subject_enum)
    subject: course_subject_enum;
    @Field((_type) => Int)
    count: number;
}

type SubcourseListEntry = { id: number; subject: string | null };

@ObjectType()
class SubcourseList {
    // All subcourses matching the filters except `subjects` (needed for subjectCounts),
    // ordered by their next lecture, followed by those without upcoming lectures (most recently updated first)
    entries: SubcourseListEntry[];
    subjects?: course_subject_enum[];
}

async function subcourseFiltersForUser(context: GraphQLContext, filters: SubcourseFilters) {
    const { search, categories, grade, onlyKnown } = filters;
    const where: Prisma.subcourseWhereInput[] = [IS_PUBLIC_SUBCOURSE()];

    if (search) {
        where.push(await subcourseSearch(search));
    }

    if (categories?.length) {
        where.push({ course: { category: { in: categories } } });
    }

    if (grade) {
        where.push({ minGrade: { lte: grade }, maxGrade: { gte: grade } });
    }

    if (onlyKnown) {
        if (isSessionPupil(context)) {
            where.push({
                OR: [
                    { subcourse_participants_pupil: { some: { pupilId: context.user.pupilId } } },
                    { waiting_list_enrollment: { some: { pupilId: context.user.pupilId } } },
                ],
            });
        } else if (isSessionStudent(context)) {
            where.push({
                OR: [
                    { subcourse_instructors_student: { some: { studentId: context.user.studentId } } },
                    { subcourse_mentors_student: { some: { studentId: context.user.studentId } } },
                ],
            });
        } else {
            // Other users (e.g. screeners) are never involved in subcourses
            where.push({ id: { in: [] } });
        }
    }

    return { AND: where };
}

function filterBySubjects(entries: SubcourseListEntry[], subjects?: course_subject_enum[]) {
    if (!subjects?.length) {
        return entries;
    }

    return entries.filter((it) => it.subject && (subjects as string[]).includes(it.subject));
}

@Resolver((of) => SubcourseList)
export class SubcourseListResolver {
    @FieldResolver((returns) => Int)
    @Authorized(Role.USER, Role.ADMIN, Role.SCREENER)
    total(@Root() list: SubcourseList) {
        return filterBySubjects(list.entries, list.subjects).length;
    }

    @FieldResolver((returns) => [SubjectCount])
    @Authorized(Role.USER, Role.ADMIN, Role.SCREENER)
    subjectCounts(@Root() list: SubcourseList): SubjectCount[] {
        const counts = new Map<string, number>();
        for (const { subject } of list.entries) {
            if (subject) {
                counts.set(subject, (counts.get(subject) ?? 0) + 1);
            }
        }

        return [...counts.entries()].map(([subject, count]) => ({ subject: subject as course_subject_enum, count }));
    }

    @FieldResolver((returns) => [Subcourse])
    @Authorized(Role.USER, Role.ADMIN, Role.SCREENER)
    @LimitedQuery()
    async subcourses(@Root() list: SubcourseList, @Arg('take', (_type) => Int) take: number, @Arg('skip', (_type) => Int, { nullable: true }) skip = 0) {
        const ids = filterBySubjects(list.entries, list.subjects)
            .slice(skip, skip + take)
            .map((it) => it.id);

        const subcourses = await prisma.subcourse.findMany({ where: { id: { in: ids } } });
        return ids.map((id) => subcourses.find((it) => it.id === id)).filter(Boolean);
    }
}

@Resolver((of) => Subcourse)
export class ExtendedFieldsSubcourseResolver {
    @Query((returns) => [Subcourse])
    @Authorized(Role.UNAUTHENTICATED)
    @LimitedQuery()
    @PublicCache()
    async subcoursesPublic(
        @Ctx() context: GraphQLContext,
        @Arg('take', { nullable: true }) take?: number,
        @Arg('skip', { nullable: true }) skip?: number,
        @Arg('search', { nullable: true }) search?: string,
        @Arg('onlyJoinable', { nullable: true }) onlyJoinable?: boolean,
        @Arg('excludeKnown', { nullable: true }) excludeKnown?: boolean
    ) {
        // All filters need to match
        const filters = [IS_PUBLIC_SUBCOURSE()];

        if (search) {
            filters.push(await subcourseSearch(search));
        }

        if (onlyJoinable) {
            filters.push({
                OR: [
                    { joinAfterStart: { equals: false }, lecture: { every: { start: { gt: new Date() } } } },
                    { joinAfterStart: { equals: true }, lecture: { some: { start: { gt: new Date() }, isCanceled: false } } },
                ],
            });
            if (isSessionPupil(context)) {
                const pupil = await getSessionPupil(context);
                const pupilGrade = gradeAsInt(pupil.grade);
                if (pupilGrade) {
                    filters.push({
                        AND: [{ minGrade: { lte: pupilGrade }, maxGrade: { gte: pupilGrade } }],
                    });
                }
                if (pupil.learningOfferConstraints.includes('ONLY_DAZ_COURSES')) {
                    filters.push({
                        course: {
                            category: 'language',
                        },
                    });
                }
            }
        }

        if (excludeKnown) {
            if (isSessionStudent(context)) {
                filters.push({
                    subcourse_instructors_student: { none: { studentId: context.user.studentId } },
                });
            } else if (isSessionPupil(context)) {
                filters.push({
                    subcourse_participants_pupil: { none: { pupilId: context.user.pupilId } },
                    waiting_list_enrollment: { none: { pupilId: context.user.pupilId } },
                });
            } /* else ignore */
        }

        let courses = await prisma.subcourse.findMany({
            where: { AND: filters },
            take,
            skip,
            orderBy: { updatedAt: 'desc' },
        });

        if (onlyJoinable) {
            courses = (await Promise.all(courses.map(async (it) => [it, (await getCourseCapacity(it)) < 1] as [subcourse, boolean])))
                .filter(([, notFull]) => notFull)
                .map(([course]) => course);
        }

        return courses;
    }

    @Query((returns) => SubcourseList)
    @Authorized(Role.USER, Role.ADMIN, Role.SCREENER)
    async subcoursesForUser(@Ctx() context: GraphQLContext, @Args() filters: SubcourseFilters): Promise<SubcourseList> {
        const subcourses = await prisma.subcourse.findMany({
            where: await subcourseFiltersForUser(context, filters),
            select: {
                id: true,
                course: {
                    select: { subject: true },
                },
                lecture: {
                    where: { isCanceled: false, start: { gte: new Date() } },
                    select: { start: true },
                    orderBy: { start: 'asc' },
                    take: 1,
                },
            },
            orderBy: { updatedAt: 'desc' },
        });

        const nextLectureStart = (subcourse: (typeof subcourses)[number]) => subcourse.lecture[0]?.start.getTime() ?? Infinity;
        subcourses.sort((a, b) => nextLectureStart(a) - nextLectureStart(b));

        return {
            entries: subcourses.map((subcourse) => ({
                id: subcourse.id,
                subject: subcourse.course?.subject ?? null,
            })),
            subjects: filters.subjects,
        };
    }

    @Query((returns) => [Subcourse])
    @Authorized(Role.ADMIN, Role.COURSE_SCREENER)
    @LimitedQuery()
    async subcourseSearch(
        @Arg('search') search: string,
        @Arg('courseStates', () => [String], { nullable: true }) courseStates: course_coursestate_enum[],
        @Arg('take', () => GraphQLInt) take: number,
        @Arg('skip', () => GraphQLInt, { nullable: true }) skip: number = 0,
        @Arg('orderBy', { nullable: true }) orderBy: string
    ) {
        const orderOptions = {
            'last-update': { updatedAt: 'desc' },
        };

        return await prisma.subcourse.findMany({
            where: {
                AND: [await subcourseSearch(search), { course: { courseState: { in: courseStates } } }],
            },
            take,
            skip,
            orderBy: orderOptions[orderBy] || {},
        });
    }

    @Query((returns) => Subcourse, { nullable: true })
    @Authorized(Role.UNAUTHENTICATED)
    async subcourse(@Ctx() context: GraphQLContext, @Arg('subcourseId', (type) => Int) subcourseId: number) {
        if (isElevated(context)) {
            // Admins and Screeners can see every subcourse:
            return await prisma.subcourse.findFirst({ where: { id: subcourseId } });
        }

        // Only one of the filters needs to match to grant the user access:
        const accessGrantFilters = [IS_PUBLIC_SUBCOURSE()];

        if (isSessionPupil(context)) {
            // A pupil has access to unpublished subcourses if they are a participant ...
            accessGrantFilters.push({
                subcourse_participants_pupil: {
                    some: { pupilId: context.user.pupilId },
                },
            });

            // ... or on the waiting list
            accessGrantFilters.push({
                subcourse_participants_pupil: {
                    some: { pupilId: context.user.pupilId },
                },
            });
        }

        if (isSessionStudent(context)) {
            // Students have access to all subcourses they own
            accessGrantFilters.push({
                subcourse_instructors_student: {
                    some: { studentId: context.user.studentId },
                },
            });
        }

        // Returns null if the subcourse does not exist,
        //  or if the user does not have access
        return await prisma.subcourse.findFirst({
            where: {
                id: subcourseId,
                OR: accessGrantFilters,
            },
        });
    }

    @FieldResolver((returns) => [Instructor])
    @Authorized(Role.UNAUTHENTICATED)
    async instructors(@Root() subcourse: Subcourse, @Ctx() context: GraphQLContext): Promise<Instructor[]> {
        const instructors = await prisma.student.findMany({
            select: { firstname: true, lastname: true, id: true, aboutMe: true },
            where: { subcourse_instructors_student: { some: { subcourseId: subcourse.id } } },
        });
        return instructors.map((it) => ({ ...it, lastname: normalizeStudentLastName(it, context) }));
    }

    @FieldResolver((returns) => [Instructor])
    @Authorized(Role.UNAUTHENTICATED)
    async mentors(@Root() subcourse: Subcourse, @Ctx() context: GraphQLContext): Promise<Instructor[]> {
        const mentors = await prisma.student.findMany({
            select: { firstname: true, lastname: true, id: true, aboutMe: true },
            where: { subcourse_mentors_student: { some: { subcourseId: subcourse.id } } },
        });
        return mentors.map((it) => ({ ...it, lastname: normalizeStudentLastName(it, context) }));
    }

    @FieldResolver((returns) => Course)
    @Authorized(Role.UNAUTHENTICATED)
    @LimitEstimated(1)
    @PublicCache()
    async course(@Root() subcourse: Subcourse) {
        return await prisma.course.findUnique({
            where: { id: subcourse.courseId },
        });
    }
    @Deprecated('Use appointments instead')
    @FieldResolver((returns) => [Lecture])
    @Authorized(Role.UNAUTHENTICATED)
    @LimitEstimated(10)
    @PublicCache()
    async lectures(@Root() subcourse: Subcourse) {
        return await prisma.lecture.findMany({
            where: {
                isCanceled: false,
                subcourseId: subcourse.id,
            },
            orderBy: { start: 'asc' },
        });
    }

    @FieldResolver((returns) => Lecture, { nullable: true })
    @Authorized(Role.UNAUTHENTICATED)
    @LimitEstimated(1)
    async firstLecture(@Root() subcourse: Subcourse) {
        return await prisma.lecture.findFirst({
            where: {
                isCanceled: false,
                subcourseId: subcourse.id,
            },
            orderBy: { start: 'asc' },
        });
    }

    @FieldResolver((returns) => Lecture, { nullable: true })
    @Authorized(Role.UNAUTHENTICATED)
    @LimitEstimated(1)
    async nextLecture(@Root() subcourse: Subcourse) {
        return await prisma.lecture.findFirst({
            where: {
                subcourseId: subcourse.id,
                isCanceled: false,
                start: { gte: new Date() },
            },
            orderBy: { start: 'asc' },
        });
    }

    @FieldResolver((returns) => Lecture, { nullable: true })
    @Authorized(Role.UNAUTHENTICATED)
    @LimitEstimated(1)
    async ongoingLecture(@Root() subcourse: Subcourse) {
        // It is assumed that only one lecture can happen at a time

        // It might be desirable to show a lecture as ongoing right before it starts,
        // so that users can prepare:
        const SLACK = 10; /* minutes */

        const inNMinutes = new Date();
        inNMinutes.setMinutes(inNMinutes.getMinutes() + SLACK);

        // Get the lecture that started last, not necessarily still ongoing
        const firstStarted = await prisma.lecture.findFirst({
            where: {
                subcourseId: subcourse.id,
                start: { lte: inNMinutes },
            },
            orderBy: { start: 'asc' },
        });

        if (!firstStarted) {
            return null;
        }

        const endsAt = new Date(firstStarted.createdAt);
        endsAt.setMinutes(endsAt.getMinutes() + firstStarted.duration + SLACK);

        if (+endsAt < Date.now()) {
            // Lecture already ended
            return null;
        }

        return firstStarted;
    }

    @FieldResolver((returns) => [Participant])
    @Authorized(Role.OWNER)
    @LimitEstimated(100)
    async participants(@Root() subcourse: Subcourse, @Ctx() context: GraphQLContext) {
        const pupils = await prisma.pupil.findMany({
            where: {
                subcourse_participants_pupil: {
                    some: {
                        subcourseId: subcourse.id,
                    },
                },
            },
            select: {
                id: true,
                firstname: true,
                lastname: true,
                grade: true,
                schooltype: true,
                aboutMe: true,
                age: true,
            },
        });
        return pupils.map((e) => ({ ...e, gradeAsInt: gradeAsInt(e.grade), age: undefined, lastname: normalizeLastName(e, context) }));
    }

    @FieldResolver((returns) => [OtherParticipant])
    @Authorized(Role.SUBCOURSE_PARTICIPANT)
    @LimitEstimated(100)
    async otherParticipants(@Ctx() context: GraphQLContext, @Root() subcourse: Subcourse) {
        const pupils = await prisma.pupil.findMany({
            where: {
                subcourse_participants_pupil: {
                    some: {
                        subcourseId: subcourse.id,
                        pupilId: { not: context.user.pupilId },
                    },
                },
            },
            select: {
                id: true,
                firstname: true,
                grade: true,
                aboutMe: true,
            },
            take: 20, // More do not matter?
        });
        return pupils.map((e) => ({ ...e, gradeAsInt: gradeAsInt(e.grade) }));
    }

    @FieldResolver((returns) => [Pupil])
    @Authorized(Role.ADMIN, Role.COURSE_SCREENER)
    @LimitEstimated(100)
    async participantsAsPupil(@Root() subcourse: Subcourse) {
        return await prisma.pupil.findMany({
            where: {
                subcourse_participants_pupil: {
                    some: {
                        subcourseId: subcourse.id,
                    },
                },
            },
        });
    }

    @FieldResolver((returns) => Number)
    @Authorized(Role.UNAUTHENTICATED)
    @PublicCache()
    async participantsCount(@Root() subcourse: Subcourse) {
        return await prisma.subcourse_participants_pupil.count({
            where: { subcourseId: subcourse.id },
        });
    }

    @FieldResolver((returns) => [Participant])
    @Authorized(Role.ADMIN, Role.OWNER, Role.COURSE_SCREENER)
    @LimitEstimated(100)
    async pupilsOnWaitinglist(@Root() subcourse: Subcourse): Promise<Participant[]> {
        const participants = await getParticipants({
            waiting_list_enrollment: { some: { subcourseId: subcourse.id } },
        });

        participants.sort(
            (a, b) =>
                +a.waiting_list_enrollment.find((it) => it.subcourseId === subcourse.id).createdAt -
                +b.waiting_list_enrollment.find((it) => it.subcourseId === subcourse.id).createdAt
        );

        return participants;
    }

    @Deprecated('Use pupilsOnWaitinglist instead')
    @FieldResolver((returns) => [Pupil])
    @Authorized(Role.ADMIN, Role.COURSE_SCREENER)
    @LimitEstimated(100)
    async pupilsWaiting(@Root() subcourse: Subcourse) {
        return await prisma.pupil.findMany({
            where: {
                waiting_list_enrollment: {
                    some: {
                        subcourseId: subcourse.id,
                    },
                },
            },
        });
    }

    @FieldResolver((returns) => Number)
    @Authorized(Role.UNAUTHENTICATED)
    @PublicCache()
    async pupilsWaitingCount(@Root() subcourse: Subcourse) {
        return await prisma.waiting_list_enrollment.count({
            where: { subcourseId: subcourse.id },
        });
    }

    @FieldResolver(() => [ProspectParticipant])
    @Authorized(Role.OWNER)
    async prospectParticipants(@Root() subcourse: Subcourse): Promise<ProspectParticipant[]> {
        const chats = getSubcourseProspects(subcourse);
        const participants = await getParticipants({
            id: {
                in: chats.map((it) => it.pupilId),
            },
        });

        return participants.map((p) => ({
            ...p,
            conversationId: chats.find((it) => it.pupilId === p.id).conversationId,
        }));
    }

    @FieldResolver((returns) => Boolean)
    @Authorized(Role.UNAUTHENTICATED)
    async isParticipant(@Ctx() context: GraphQLContext, @Root() subcourse: Required<Subcourse>, @Arg('pupilId', { nullable: true }) pupilId: number) {
        if (!isElevated(context) && !isSessionPupil(context)) {
            return false;
        }

        const pupil = await getSessionPupil(context, pupilId);
        return isParticipant(subcourse, pupil);
    }

    @FieldResolver((returns) => Boolean)
    @Authorized(Role.UNAUTHENTICATED)
    async isInstructor(@Ctx() context: GraphQLContext, @Root() subcourse: Subcourse, @Arg('studentId', { nullable: true }) studentId: number) {
        if (!isElevated(context) && !isSessionStudent(context)) {
            return false;
        }

        const student = await getSessionStudent(context, studentId);
        return (await prisma.subcourse_instructors_student.count({ where: { subcourseId: subcourse.id, studentId: student.id } })) > 0;
    }

    @FieldResolver((returns) => Boolean)
    @Authorized(Role.UNAUTHENTICATED)
    async isMentor(@Ctx() context: GraphQLContext, @Root() subcourse: Subcourse, @Arg('studentId', { nullable: true }) studentId: number) {
        if (!isElevated(context) && !isSessionStudent(context)) {
            return false;
        }

        const student = await getSessionStudent(context, studentId);
        return isSubcourseMentor(subcourse.id, student.id);
    }

    @FieldResolver((returns) => Boolean)
    @Authorized(Role.UNAUTHENTICATED)
    async isOnWaitingList(@Ctx() context: GraphQLContext, @Root() subcourse: Subcourse, @Arg('pupilId', { nullable: true }) pupilId: number) {
        if (!isElevated(context) && !isSessionPupil(context)) {
            return false;
        }

        const pupil = await getSessionPupil(context, pupilId);
        return (await prisma.waiting_list_enrollment.count({ where: { subcourseId: subcourse.id, pupilId: pupil.id } })) > 0;
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.ADMIN, Role.PUPIL, Role.COURSE_SCREENER)
    async canJoin(@Ctx() context: GraphQLContext, @Root() subcourse: Required<Subcourse>, @Arg('pupilId', { nullable: true }) pupilId: number) {
        const pupil = await getSessionPupil(context, pupilId);
        return await canJoinSubcourse(subcourse, pupil);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.ADMIN, Role.PUPIL, Role.COURSE_SCREENER)
    async canJoinWaitinglist(@Ctx() context: GraphQLContext, @Root() subcourse: Required<Subcourse>, @Arg('pupilId', { nullable: true }) pupilId: number) {
        const pupil = await getSessionPupil(context, pupilId);
        return await couldJoinSubcourse(subcourse, pupil);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.ADMIN, Role.OWNER, Role.COURSE_SCREENER)
    async canPublish(@Root() subcourse: Required<Subcourse>) {
        return await canPublish(subcourse);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.ADMIN, Role.OWNER, Role.COURSE_SCREENER)
    async canCancel(@Root() subcourse: Required<Subcourse>) {
        return await canCancel(subcourse);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.ADMIN, Role.OWNER, Role.COURSE_SCREENER)
    async canEdit(@Root() subcourse: Required<Subcourse>) {
        return await canEditSubcourse(subcourse);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.ADMIN, Role.OWNER, Role.COURSE_SCREENER)
    async canDelete(@Root() subcourse: Required<Subcourse>) {
        return await canDeleteSubcourse(subcourse);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.PARTICIPANT, Role.INSTRUCTOR, Role.SUBCOURSE_MENTOR, Role.COURSE_SCREENER)
    async canContactInstructor(@Root() subcourse: Required<Subcourse>) {
        return await canContactInstructors(subcourse);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.PARTICIPANT, Role.INSTRUCTOR, Role.SUBCOURSE_MENTOR, Role.COURSE_SCREENER)
    async canContactParticipants(@Root() subcourse: Required<Subcourse>) {
        return await canContactParticipants(subcourse);
    }

    @FieldResolver((returns) => Number)
    @Authorized(Role.PARTICIPANT, Role.INSTRUCTOR, Role.SUBCOURSE_MENTOR, Role.COURSE_SCREENER)
    async capacity(@Root() subcourse: Required<Subcourse>) {
        return await getCourseCapacity(subcourse);
    }

    @FieldResolver((returns) => [Lecture])
    @Authorized(Role.UNAUTHENTICATED)
    async appointments(@Root() subcourse: Subcourse, @Ctx() context: GraphQLContext) {
        return await prisma.lecture.findMany({
            where: {
                subcourseId: subcourse.id,
                isCanceled: false,
                // Temporal hotfix for the Hausaufgabenhilfe
                ...(subcourse.allowMentoring ? { start: { gt: moment().subtract(1, 'week').toDate() } } : {}),
            },
            orderBy: { start: 'asc' },
        });
    }

    @FieldResolver((returns) => [Lecture])
    @Authorized(Role.USER)
    async joinedAppointments(
        @Root() subcourse: Subcourse,
        @Ctx() context: GraphQLContext,
        @Arg('as', () => AppointmentRole, { nullable: true, defaultValue: AppointmentRole.participant }) asRole: AppointmentRole
    ) {
        return await prisma.lecture.findMany({
            where: {
                subcourseId: subcourse.id,
                isCanceled: false,
                [asRole === AppointmentRole.organizer ? 'organizerIds' : 'participantIds']: {
                    has: context.user.userID,
                },
                // Temporal hotfix for the Hausaufgabenhilfe
                ...(subcourse.allowMentoring ? { start: { gt: moment().subtract(1, 'week').toDate() } } : {}),
            },
            orderBy: { start: 'asc' },
        });
    }

    @FieldResolver((returns) => Chat, { nullable: true })
    @Authorized(Role.ADMIN)
    async chat(@Root() subcourse: Required<Subcourse>) {
        if (!subcourse.conversationId) {
            return null;
        }

        return await getChat(subcourse.conversationId);
    }

    @FieldResolver((returns) => Decision)
    @Authorized(Role.OWNER, Role.ADMIN)
    async canPromote(@Ctx() context: GraphQLContext, @Root() subcourse: Required<Subcourse>) {
        const { user } = context;
        const isAdmin = user.roles.includes(Role.ADMIN);
        return await canPromoteSubcourse(subcourse, isAdmin ? SubcoursePromotionType.admin : SubcoursePromotionType.instructor);
    }

    @FieldResolver((returns) => Boolean)
    @Authorized(Role.OWNER, Role.ADMIN)
    async wasPromotedByInstructor(@Ctx() context: GraphQLContext, @Root() subcourse: Required<Subcourse>) {
        const promotionCount = await prisma.subcourse_promotion.count({
            where: { type: SubcoursePromotionType.instructor, subcourseId: subcourse.id },
        });
        // TODO: Remove alreadyPromoted after migrations
        return promotionCount > 0 || subcourse.alreadyPromoted;
    }

    @FieldResolver((returns) => Boolean)
    @Authorized(Role.ADMIN)
    async wasPromotedByAdmin(@Ctx() context: GraphQLContext, @Root() subcourse: Required<Subcourse>) {
        const promotionCount = await prisma.subcourse_promotion.count({
            where: { type: SubcoursePromotionType.admin, subcourseId: subcourse.id },
        });
        return promotionCount > 0;
    }
}
