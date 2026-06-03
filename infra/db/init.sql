-- Click Me — DB 부트스트랩 (ADR-0002: 스키마 격리 + 최소권한, Flyway 미사용)
-- docker-compose의 postgres가 최초 1회(빈 데이터 디렉터리) 실행.
-- app 스키마=Python/Alembic, auth 스키마=Java/Spring(여기서 1회 생성).

CREATE SCHEMA IF NOT EXISTS app;
CREATE SCHEMA IF NOT EXISTS auth;

-- 서비스별 최소권한 계정 (dev 기본값 — 운영은 시크릿으로 교체)
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user LOGIN PASSWORD 'app_pw';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'auth_user') THEN
    CREATE ROLE auth_user LOGIN PASSWORD 'auth_pw';
  END IF;
END $$;

-- app_user → app 스키마만 / auth_user → auth 스키마만 (교차 USAGE 미부여 = 기본 거부)
GRANT USAGE, CREATE ON SCHEMA app TO app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT ALL ON TABLES TO app_user;
GRANT USAGE, CREATE ON SCHEMA auth TO auth_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA auth GRANT ALL ON TABLES TO auth_user;

-- auth 테이블 (Java/Spring 소유 · Flyway 없이 1회 생성 — 작고 안정적)
CREATE TABLE IF NOT EXISTS auth.users (
  user_id    BIGSERIAL PRIMARY KEY,
  username   VARCHAR(255) UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auth.credentials (
  user_id       BIGINT PRIMARY KEY REFERENCES auth.users(user_id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth.user_roles (
  user_id BIGINT NOT NULL REFERENCES auth.users(user_id) ON DELETE CASCADE,
  role    VARCHAR(64) NOT NULL,
  PRIMARY KEY (user_id, role)
);
