// Output presets. `maxMusic` is the longest music a post may carry on that
// platform, in seconds (null = no platform limit). Check these against each
// platform's current rules and edit them here; the rest of the app reads them.
export const PLATFORMS = [
  { id: 'ig-reels', name: 'Instagram Reels', width: 1080, height: 1920, ratio: '9:16', maxMusic: 90 },
  { id: 'ig-story', name: 'Instagram Story', width: 1080, height: 1920, ratio: '9:16', maxMusic: 60 },
  { id: 'ig-feed', name: 'Instagram Feed', width: 1080, height: 1350, ratio: '4:5', maxMusic: 90 },
  { id: 'tiktok', name: 'TikTok', width: 1080, height: 1920, ratio: '9:16', maxMusic: 60 },
  { id: 'yt-shorts', name: 'YouTube Shorts', width: 1080, height: 1920, ratio: '9:16', maxMusic: 60 },
  { id: 'yt-video', name: 'YouTube video', width: 1920, height: 1080, ratio: '16:9', maxMusic: null },
];

// Seconds kept free under a platform limit, so a recorder's lead-in never
// pushes the file over it.
export const LIMIT_MARGIN = 0.4;

export function getPlatform(id) {
  return PLATFORMS.find((p) => p.id === id) ?? PLATFORMS[0];
}

// Longest section (seconds) allowed for a platform and a song.
export function maxSectionLength(platform, songDuration) {
  if (platform.maxMusic == null) return songDuration;
  return Math.min(songDuration, platform.maxMusic - LIMIT_MARGIN);
}
