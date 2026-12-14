-- Runs once, on first initialisation of the PostgreSQL volume.
-- A separate database keeps automated tests away from development data.
CREATE DATABASE reachinbox_test;
