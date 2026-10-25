-- Low-privilege user for the cancellation permission test (B04): it can connect but has
-- no CONNECTION_ADMIN, so KILL on another user's thread fails with ER_KILL_DENIED_ERROR.
CREATE USER 'qaps_low'@'%' IDENTIFIED BY 'qaps_low';
GRANT USAGE ON *.* TO 'qaps_low'@'%';

-- End-to-end profile test user (B10): distinctive password so tests can prove it
-- never reaches the app's SQLite file. Dev-only credentials.
CREATE USER 'qaps_e2e'@'%' IDENTIFIED BY 'e2e-only-Sx7q-pw';
GRANT SELECT ON qaps_test.* TO 'qaps_e2e'@'%';
