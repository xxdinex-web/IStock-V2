-- Money sent and money received become separate records, linked many-to-many, with groups and slips.
-- Only adds tables and copies the existing transfers into them; "MoneyTransfer" and its slips are left
-- as they are. Deploy the app version that uses these tables BEFORE applying this: the version before
-- it still writes to "MoneyTransfer", and transfers saved there after the copy wouldn't be carried over.
-- CreateTable
CREATE TABLE "MoneySent" (
    "id" TEXT NOT NULL,
    "submissionKey" TEXT,
    "sentDate" TIMESTAMP(3) NOT NULL,
    "lkrAmount" DECIMAL(65,30) NOT NULL,
    "recipientName" TEXT,
    "recipientAccount" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "groupId" TEXT,
    "createdById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoneySent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoneyReceived" (
    "id" TEXT NOT NULL,
    "submissionKey" TEXT,
    "receivedDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "foreignAmount" DECIMAL(65,30) NOT NULL,
    "payerName" TEXT,
    "payerAccount" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "groupId" TEXT,
    "createdById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoneyReceived_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoneyLink" (
    "id" TEXT NOT NULL,
    "sentId" TEXT NOT NULL,
    "receivedId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MoneyLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoneyGroup" (
    "id" TEXT NOT NULL,
    "submissionKey" TEXT,
    "name" TEXT NOT NULL,
    "fromDate" TIMESTAMP(3) NOT NULL,
    "toDate" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoneyGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoneySlip" (
    "id" TEXT NOT NULL,
    "sentId" TEXT,
    "receivedId" TEXT,
    "fileUrl" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MoneySlip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MoneySent_submissionKey_key" ON "MoneySent"("submissionKey");

-- CreateIndex
CREATE INDEX "MoneySent_sentDate_idx" ON "MoneySent"("sentDate");

-- CreateIndex
CREATE INDEX "MoneySent_groupId_idx" ON "MoneySent"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "MoneyReceived_submissionKey_key" ON "MoneyReceived"("submissionKey");

-- CreateIndex
CREATE INDEX "MoneyReceived_receivedDate_idx" ON "MoneyReceived"("receivedDate");

-- CreateIndex
CREATE INDEX "MoneyReceived_groupId_idx" ON "MoneyReceived"("groupId");

-- CreateIndex
CREATE INDEX "MoneyLink_receivedId_idx" ON "MoneyLink"("receivedId");

-- CreateIndex
CREATE UNIQUE INDEX "MoneyLink_sentId_receivedId_key" ON "MoneyLink"("sentId", "receivedId");

-- CreateIndex
CREATE UNIQUE INDEX "MoneyGroup_submissionKey_key" ON "MoneyGroup"("submissionKey");

-- CreateIndex
CREATE INDEX "MoneySlip_sentId_idx" ON "MoneySlip"("sentId");

-- CreateIndex
CREATE INDEX "MoneySlip_receivedId_idx" ON "MoneySlip"("receivedId");

-- AddForeignKey
ALTER TABLE "MoneySent" ADD CONSTRAINT "MoneySent_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "MoneyGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneyReceived" ADD CONSTRAINT "MoneyReceived_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "MoneyGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneyLink" ADD CONSTRAINT "MoneyLink_sentId_fkey" FOREIGN KEY ("sentId") REFERENCES "MoneySent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneyLink" ADD CONSTRAINT "MoneyLink_receivedId_fkey" FOREIGN KEY ("receivedId") REFERENCES "MoneyReceived"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneySlip" ADD CONSTRAINT "MoneySlip_sentId_fkey" FOREIGN KEY ("sentId") REFERENCES "MoneySent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MoneySlip" ADD CONSTRAINT "MoneySlip_receivedId_fkey" FOREIGN KEY ("receivedId") REFERENCES "MoneyReceived"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Deny-all for Supabase PostgREST, same as every other table (see 20260904120000_enable_rls_public_tables).
ALTER TABLE public."MoneySent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MoneyReceived" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MoneyLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MoneyGroup" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MoneySlip" ENABLE ROW LEVEL SECURITY;

-- Each existing transfer becomes one sent + one received, linked. Both keep the transfer's id (so do
-- transfers in old backup files, see splitOldTransfers in src/lib/backup.ts). Slips go to the sent side.
INSERT INTO "MoneySent" ("id", "submissionKey", "sentDate", "lkrAmount", "recipientName", "recipientAccount", "reference", "note", "createdById", "deletedAt", "createdAt", "updatedAt")
SELECT "id", "submissionKey", "sentDate", "lkrAmount", "recipientName", "recipientAccount", "reference", "note", "createdById", "deletedAt", "createdAt", "updatedAt" FROM "MoneyTransfer";

INSERT INTO "MoneyReceived" ("id", "submissionKey", "receivedDate", "currency", "foreignAmount", "createdById", "deletedAt", "createdAt", "updatedAt")
SELECT "id", "submissionKey", "sentDate", "currency", "foreignAmount", "createdById", "deletedAt", "createdAt", "updatedAt" FROM "MoneyTransfer";

INSERT INTO "MoneyLink" ("id", "sentId", "receivedId", "createdAt")
SELECT "id", "id", "id", "createdAt" FROM "MoneyTransfer";

INSERT INTO "MoneySlip" ("id", "sentId", "fileUrl", "fileName", "createdAt")
SELECT "id", "moneyTransferId", "fileUrl", "fileName", "createdAt" FROM "MoneyTransferSlip";
