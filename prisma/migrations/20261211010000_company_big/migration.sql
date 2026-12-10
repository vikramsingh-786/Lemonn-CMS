-- The big companies (the admin's Nifty 500 upload): only their NSE and BSE filings become stories.
ALTER TABLE "Company" ADD COLUMN "bigCompany" BOOLEAN NOT NULL DEFAULT false;
