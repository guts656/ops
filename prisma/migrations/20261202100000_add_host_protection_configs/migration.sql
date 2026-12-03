CREATE TABLE "host_protection_configs" (
    "host_id" TEXT NOT NULL,
    "firewall" BOOLEAN NOT NULL DEFAULT true,
    "antivirus" BOOLEAN NOT NULL DEFAULT true,
    "backup" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "host_protection_configs_pkey" PRIMARY KEY ("host_id"),
    CONSTRAINT "host_protection_configs_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "hosts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
