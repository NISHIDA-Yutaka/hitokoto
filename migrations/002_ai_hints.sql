-- 「これは難解だな…」で AI が考えたヒント。ゲームが終わるまで誰にも見せない
-- 本番: sudo -u postgres psql -d hitokoto -f migrations/002_ai_hints.sql
-- 開発: psql -d hitokoto_dev -f migrations/002_ai_hints.sql
-- 本番のロール hitokoto への読み書きの許可は、db-init.sql の default privileges で付く
CREATE TABLE ai_hints (
  id          bigserial PRIMARY KEY,
  game_id     uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  turn_no     smallint NOT NULL,                 -- この番号の手番の電報を考えているときに押した
  seat        char(1) NOT NULL CHECK (seat IN ('A','B')),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed')),
  result      jsonb,                             -- 採用した案、ボツ案と理由
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (game_id, turn_no, seat)
);
