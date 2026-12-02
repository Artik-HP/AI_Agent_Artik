CREATE TABLE fun_characters(
 user_id BIGINT PRIMARY KEY REFERENCES fun_profiles(user_id),
 sheet JSONB NOT NULL CHECK(jsonb_typeof(sheet) = 'object'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO feature_flags(feature_id,enabled) VALUES('rpg',true) ON CONFLICT DO NOTHING;
