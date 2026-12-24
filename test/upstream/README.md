These are fluent-ffmpeg 2.1.3's own tests (MIT, see LICENSE), run against this library.

Changes: tests are skipped when they need something Windows lacks (POSIX signals, some file name
characters) or when flvtool is not installed, and one relative preset path was made absolute.
Tests that stop ffmpeg midway read their input at its native speed, so that fast machines do not finish first, and
removing their output is retried while Windows still has it locked.
