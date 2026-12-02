-- CreateEnum
CREATE TYPE "instant_certificate_extra_hours_type" AS ENUM ('match', 'homework_help');

-- AlterTable
ALTER TABLE "instant_certificate" ADD COLUMN     "extraHomeworkHelpDuration" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "extraMatchDuration" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "instant_certificate_extra_hours" (
    "id" SERIAL NOT NULL,
    "createdAt" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "studentId" INTEGER NOT NULL,
    "type" "instant_certificate_extra_hours_type" NOT NULL,
    "duration" INTEGER NOT NULL,
    "reason" VARCHAR NOT NULL,
    "createdBy" VARCHAR NOT NULL,

    CONSTRAINT "instant_certificate_extra_hours_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "instant_certificate_extra_hours" ADD CONSTRAINT "instant_certificate_extra_hours_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
