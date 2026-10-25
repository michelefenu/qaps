-- Multi-result procedure for B24 (several result sets from one statement). Applied on
-- a fresh volume; for a running DB: docker compose exec mysql mysql -uroot -pqaps-root < this file.
USE qaps_test;
DROP PROCEDURE IF EXISTS two_sets;
DELIMITER //
CREATE PROCEDURE two_sets()
BEGIN
  SELECT 1 AS a;
  SELECT 2 AS b, 3 AS c UNION ALL SELECT 4, 5;
END //
DELIMITER ;
GRANT EXECUTE ON PROCEDURE qaps_test.two_sets TO 'qaps_e2e'@'%';
