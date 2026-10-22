-- Multi-result procedure for B24 (several result sets from one statement). Applied on
-- a fresh volume; for a running DB: docker compose exec mysql mysql -uroot -pthreshold-root < this file.
USE threshold_test;
DROP PROCEDURE IF EXISTS two_sets;
DELIMITER //
CREATE PROCEDURE two_sets()
BEGIN
  SELECT 1 AS a;
  SELECT 2 AS b, 3 AS c UNION ALL SELECT 4, 5;
END //
DELIMITER ;
GRANT EXECUTE ON PROCEDURE threshold_test.two_sets TO 'threshold_e2e'@'%';
