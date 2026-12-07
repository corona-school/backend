import { subcourse as Subcourse, lecture as Lecture } from '@prisma/client';
import { prisma } from '../prisma';

export async function getFirstLecture(subcourse: Subcourse): Promise<Lecture> {
    return await prisma.lecture.findFirstOrThrow({
        where: { subcourseId: subcourse.id, isCanceled: false },
        orderBy: { start: 'asc' },
    });
}

// The first lecture that has not started yet, or null if all lectures are in the past
export async function getNextLecture(subcourse: Subcourse): Promise<Lecture | null> {
    return await prisma.lecture.findFirst({
        where: { subcourseId: subcourse.id, isCanceled: false, start: { gte: new Date() } },
        orderBy: { start: 'asc' },
    });
}

export async function getLastLecture(subcourse: Subcourse): Promise<Lecture | null> {
    return await prisma.lecture.findFirst({
        where: { subcourseId: subcourse.id, isCanceled: false },
        orderBy: { start: 'desc' },
    });
}
