-- Money sent in Sri Lanka, with slips. Only adds new tables: nothing existing is touched, so it is
-- safe to apply to the live database before the new app version is deployed.
-- CreateTable
CREATE TABLE "MoneyTransfer" (
    "id" TEXT NOT NULL,
    "submissionKey" TEXT,
    "sentDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "foreignAmount" DECIMAL(65,30) NOT NULL,
    "lkrAmount" DECIMAL(65,30) NOT NULL,
    "recipientName" TEXT,
    "recipientAccount" TEXT,
    "reference" TEXT,
    "note" TEXT,
    "createdById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MoneyTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MoneyTransferSlip" (
    "id" TEXT NOT NULL,
    "moneyTransferId" TEXT NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MoneyTransferSlip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MoneyTransfer_submissionKey_key" ON "MoneyTransfer"("submissionKey");

-- CreateIndex
CREATE INDEX "MoneyTransfer_sentDate_idx" ON "MoneyTransfer"("sentDate");

-- CreateIndex
CREATE INDEX "MoneyTransferSlip_moneyTransferId_idx" ON "MoneyTransferSlip"("moneyTransferId");

-- AddForeignKey
ALTER TABLE "MoneyTransferSlip" ADD CONSTRAINT "MoneyTransferSlip_moneyTransferId_fkey" FOREIGN KEY ("moneyTransferId") REFERENCES "MoneyTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Deny-all for Supabase PostgREST, same as every other table (see 20260904120000_enable_rls_public_tables).
ALTER TABLE public."MoneyTransfer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."MoneyTransferSlip" ENABLE ROW LEVEL SECURITY;
