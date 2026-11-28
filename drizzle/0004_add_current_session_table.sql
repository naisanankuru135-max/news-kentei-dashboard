CREATE TABLE `current_session` (
	`id` integer PRIMARY KEY NOT NULL,
	`mode` text NOT NULL,
	`category` text,
	`quiz_ids` text NOT NULL,
	`current_index` integer DEFAULT 0 NOT NULL,
	`current_question_id` text,
	`answers` text DEFAULT '{}' NOT NULL,
	`pending_selection` text DEFAULT '[]' NOT NULL,
	`pending_question_id` text,
	`started_at` text NOT NULL,
	`updated_at` integer NOT NULL
);
