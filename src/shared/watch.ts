/**
 * Watch page: official live-TV and streaming services.
 * `drm: true` services use protected video (Widevine), which the built-in
 * browser can't play, so they open in the default browser. The main process
 * only opens URLs from this list (by id).
 */
export interface WatchService {
  id: string;
  name: string;
  note: string;
  url: string;
  kind: 'live' | 'stream';
  free: boolean;
  drm: boolean;
  /** Country / region note, if it only works in some places. */
  region?: string;
}

export const WATCH_SERVICES: readonly WatchService[] = [
  // ---- Free live TV channels
  { id: 'pluto', name: 'Pluto TV', note: '250+ free live channels', url: 'https://pluto.tv/live-tv', kind: 'live', free: true, drm: false },
  { id: 'samsung', name: 'Samsung TV Plus', note: 'Free live channels', url: 'https://www.samsungtvplus.com/', kind: 'live', free: true, drm: false },
  { id: 'plex-live', name: 'Plex Live TV', note: 'Free live channels', url: 'https://watch.plex.tv/live-tv', kind: 'live', free: true, drm: false },
  { id: 'xumo', name: 'Xumo Play', note: 'Free live channels', url: 'https://play.xumo.com/', kind: 'live', free: true, drm: false, region: 'US' },
  { id: 'roku', name: 'The Roku Channel', note: 'Free live TV and movies', url: 'https://therokuchannel.roku.com/', kind: 'live', free: true, drm: false, region: 'US' },
  { id: 'tubi-live', name: 'Tubi Live', note: 'Free live news and sports', url: 'https://tubitv.com/live', kind: 'live', free: true, drm: false },
  { id: 'pbs', name: 'PBS Livestream', note: 'Your local PBS station', url: 'https://www.pbs.org/livestream', kind: 'live', free: true, drm: false, region: 'US' },
  { id: 'nasa', name: 'NASA+', note: 'Live launches and space', url: 'https://plus.nasa.gov/', kind: 'live', free: true, drm: false },
  { id: 'abc-news', name: 'ABC News Live', note: '24/7 news', url: 'https://abcnews.go.com/Live', kind: 'live', free: true, drm: false },
  { id: 'nbc-now', name: 'NBC News NOW', note: '24/7 news', url: 'https://www.nbcnews.com/now', kind: 'live', free: true, drm: false },
  { id: 'cbs-news', name: 'CBS News 24/7', note: '24/7 news', url: 'https://www.cbsnews.com/live/', kind: 'live', free: true, drm: false },
  { id: 'bloomberg', name: 'Bloomberg TV', note: 'Markets and business', url: 'https://www.bloomberg.com/live', kind: 'live', free: true, drm: false },
  { id: 'sky-news', name: 'Sky News', note: 'UK and world news', url: 'https://news.sky.com/watch-live', kind: 'live', free: true, drm: false },
  { id: 'aljazeera', name: 'Al Jazeera English', note: 'World news', url: 'https://www.aljazeera.com/live', kind: 'live', free: true, drm: false },
  { id: 'france24', name: 'France 24', note: 'World news in English', url: 'https://www.france24.com/en/live', kind: 'live', free: true, drm: false },
  { id: 'dw', name: 'DW News', note: 'World news in English', url: 'https://www.dw.com/en/live-tv/channel-english', kind: 'live', free: true, drm: false },
  // ---- Cable / live-TV subscriptions (sign in with your account)
  { id: 'youtube-tv', name: 'YouTube TV', note: 'Cable channels, sign in', url: 'https://tv.youtube.com/', kind: 'live', free: false, drm: true, region: 'US' },
  { id: 'sling', name: 'Sling TV', note: 'Cable channels, sign in', url: 'https://watch.sling.com/', kind: 'live', free: false, drm: true, region: 'US' },
  { id: 'hulu-live', name: 'Hulu + Live TV', note: 'Cable channels, sign in', url: 'https://www.hulu.com/live-tv', kind: 'live', free: false, drm: true, region: 'US' },
  { id: 'fubo', name: 'Fubo', note: 'Sports and cable channels', url: 'https://www.fubo.tv/', kind: 'live', free: false, drm: true },
  { id: 'directv', name: 'DIRECTV Stream', note: 'Cable channels, sign in', url: 'https://stream.directv.com/', kind: 'live', free: false, drm: true, region: 'US' },
  { id: 'philo', name: 'Philo', note: 'Entertainment channels', url: 'https://www.philo.com/', kind: 'live', free: false, drm: true, region: 'US' },
  { id: 'xfinity', name: 'Xfinity Stream', note: 'Use your Xfinity TV login', url: 'https://www.xfinity.com/stream/', kind: 'live', free: false, drm: true, region: 'US' },
  { id: 'spectrum', name: 'Spectrum TV', note: 'Use your Spectrum login', url: 'https://watch.spectrum.net/', kind: 'live', free: false, drm: true, region: 'US' },
  // ---- Streaming (free)
  { id: 'youtube', name: 'YouTube', note: 'Videos, live streams, free movies', url: 'https://www.youtube.com/', kind: 'stream', free: true, drm: false },
  { id: 'tubi', name: 'Tubi', note: 'Free movies and shows', url: 'https://tubitv.com/', kind: 'stream', free: true, drm: false },
  { id: 'pluto-od', name: 'Pluto TV On Demand', note: 'Free movies and shows', url: 'https://pluto.tv/on-demand', kind: 'stream', free: true, drm: false },
  { id: 'plex', name: 'Plex', note: 'Free movies and shows', url: 'https://watch.plex.tv/', kind: 'stream', free: true, drm: false },
  { id: 'kanopy', name: 'Kanopy', note: 'Free with a library card', url: 'https://www.kanopy.com/', kind: 'stream', free: true, drm: true },
  { id: 'hoopla', name: 'hoopla', note: 'Free with a library card', url: 'https://www.hoopladigital.com/', kind: 'stream', free: true, drm: true },
  { id: 'twitch', name: 'Twitch', note: 'Live game streams', url: 'https://www.twitch.tv/', kind: 'stream', free: true, drm: false },
  // ---- Streaming (subscriptions)
  { id: 'netflix', name: 'Netflix', note: 'Subscription', url: 'https://www.netflix.com/', kind: 'stream', free: false, drm: true },
  { id: 'disney', name: 'Disney+', note: 'Subscription', url: 'https://www.disneyplus.com/', kind: 'stream', free: false, drm: true },
  { id: 'max', name: 'Max', note: 'Subscription', url: 'https://www.max.com/', kind: 'stream', free: false, drm: true },
  { id: 'prime', name: 'Prime Video', note: 'Subscription', url: 'https://www.primevideo.com/', kind: 'stream', free: false, drm: true },
  { id: 'hulu', name: 'Hulu', note: 'Subscription', url: 'https://www.hulu.com/', kind: 'stream', free: false, drm: true, region: 'US' },
  { id: 'peacock', name: 'Peacock', note: 'Subscription', url: 'https://www.peacocktv.com/', kind: 'stream', free: false, drm: true },
  { id: 'paramount', name: 'Paramount+', note: 'Subscription', url: 'https://www.paramountplus.com/', kind: 'stream', free: false, drm: true },
  { id: 'appletv', name: 'Apple TV+', note: 'Subscription', url: 'https://tv.apple.com/', kind: 'stream', free: false, drm: true },
  { id: 'crunchyroll', name: 'Crunchyroll', note: 'Anime, subscription', url: 'https://www.crunchyroll.com/', kind: 'stream', free: false, drm: true },
];

/** JustWatch search: shows where a movie or show is legally available. */
export const whereToWatchUrl = (q: string) => `https://www.justwatch.com/us/search?q=${encodeURIComponent(q.slice(0, 120))}`;
