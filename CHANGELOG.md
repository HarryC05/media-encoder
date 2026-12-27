# Changelog

## 1.3.0
- Prefer an English audio track (new `AUDIO_PREFERRED_LANG`, default `eng`) for the stereo AAC downmix and default flag, falling back to the first track
- Clear inherited default flags on copied audio tracks so only the downmix is default

## 1.2.1
- Label secondary audio tracks with codec/channel count for easier manual selection in Plex

## 1.2.0
- enhance ffmpeg encoding options
- add codec policy and HEVC support
- improve logging
- refine error handling

## 1.1.2
- Fix issue with hanging runs

## 1.1.1
- Update status if previous was failed
- Add entry with original file name
- Mark success by id and update the path on completion

## 1.1.0
- Add telegram fail notifications

## 1.0.2
- update the file size on success (#4)
- Added backfill script to update the meta of each row in the db

## 1.0.1
- Store the final file path instead of the initial file path (#1)

## 1.0.0
- Initial Release