CREATE INDEX IF NOT EXISTS "images_user_id_created_at_idx" ON "images" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_tokens_token_hash_idx" ON "email_tokens" ("token_hash");
