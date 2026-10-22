-- Low-privilege user for the cancellation permission test (B04): it can connect but has
-- no CONNECTION_ADMIN, so KILL on another user's thread fails with ER_KILL_DENIED_ERROR.
CREATE USER 'threshold_low'@'%' IDENTIFIED BY 'threshold_low';
GRANT USAGE ON *.* TO 'threshold_low'@'%';

-- End-to-end profile test user (B10): distinctive password so tests can prove it
-- never reaches the app's SQLite file. Dev-only credentials.
CREATE USER 'threshold_e2e'@'%' IDENTIFIED BY 'e2e-only-Sx7q-pw';
GRANT SELECT ON threshold_test.* TO 'threshold_e2e'@'%';
