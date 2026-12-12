CREATE TABLE `space_pinned_items` (
	`unique_id` text PRIMARY KEY NOT NULL,
	`profile_id` text NOT NULL,
	`space_id` text NOT NULL,
	`parent_id` text,
	`kind` text NOT NULL,
	`title` text,
	`saved_url` text,
	`saved_title` text,
	`favicon_url` text,
	`collapsed` integer DEFAULT false NOT NULL,
	`position` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_space_pinned_items_space_id` ON `space_pinned_items` (`space_id`);