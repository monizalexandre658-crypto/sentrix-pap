
-- CreateTable
CREATE TABLE "InstallationSignature" (
    "installationId" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "signerName" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstallationSignature_pkey" PRIMARY KEY ("installationId")
);

-- AddForeignKey
ALTER TABLE "InstallationSignature" ADD CONSTRAINT "InstallationSignature_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "Installation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

