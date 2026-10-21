-- Low-privilege user for the cancellation permission test (B04): it can connect but has
-- no CONNECTION_ADMIN, so KILL on another user's thread fails with ER_KILL_DENIED_ERROR.
CREATE USER 'cairn_low'@'%' IDENTIFIED BY 'cairn_low';
GRANT USAGE ON *.* TO 'cairn_low'@'%';
