-- Sends one iMessage from this Mac's Messages app. Used by watch's "phone_cmd" setting:
--   ["/usr/bin/osascript", "<this file>", "<recipient phone or Apple ID email>"]
-- watch adds the message as the last argument. A nonzero exit means it was not sent.
on run argv
	if (count of argv) < 2 then error "usage: imessage.applescript <recipient> <message>" number 2
	set recipient to item 1 of argv
	set msg to item -1 of argv
	tell application "Messages"
		set svc to first account whose service type = iMessage
		send msg to participant recipient of svc
	end tell
end run
