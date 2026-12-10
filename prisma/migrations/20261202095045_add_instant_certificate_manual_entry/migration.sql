-- CreateEnum
CREATE TYPE "instant_certificate_manual_entry_type" AS ENUM ('match', 'homework_help');

-- AlterTable
ALTER TABLE "instant_certificate" ADD COLUMN     "manualHomeworkHelpDuration" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "manualMatchAppointmentsCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "manualMatchDuration" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "instant_certificate_manual_entry" (
    "id" SERIAL NOT NULL,
    "createdAt" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "studentId" INTEGER NOT NULL,
    "type" "instant_certificate_manual_entry_type" NOT NULL,
    "duration" INTEGER NOT NULL,
    "appointmentsCount" INTEGER NOT NULL DEFAULT 0,
    "reason" VARCHAR NOT NULL,
    "createdBy" VARCHAR NOT NULL,

    CONSTRAINT "instant_certificate_manual_entry_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "instant_certificate_manual_entry" ADD CONSTRAINT "instant_certificate_manual_entry_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "student"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
