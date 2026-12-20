export type ProviderId = 'moviebox' | 'castle' | 'pikashow' | 'anifam' | 'mxplayer' | 'music';

export type PlaybackProviderId = ProviderId | 'tmdb' | 'livetv';

export type PlaybackMode = 'direct' | 'proxied';

export type PlaybackErrorCategory =
  | 'provider_access_restricted'
  | 'expired_signed_url'
  | 'auth_failed'
  | 'cors_restricted'
  | 'drm_failed'
  | 'unsupported_codec'
  | 'network_timeout'
  | 'rate_limited'
  | 'invalid_manifest'
  | 'backend_unavailable'
  | 'unknown';

export interface StructuredPlaybackError {
  category: PlaybackErrorCategory;
  title: string;
  message: string;
  provider?: PlaybackProviderId;
  httpStatus?: number;
  retryable?: boolean;
  suggestSwitchProvider?: boolean;
  technicalDetail?: string;
}

export interface CastMember {
  name: string;
  role: string;
  avatar: string;
}

export interface EpisodeInfo {
  episode: number;
  title: string;
  duration: string;
  stillPath: string;
  episodeId?: string;
}

export interface SeasonInfo {
  season: number;
  episodeList: EpisodeInfo[];
  resolutions: number[];
  resolutionEpCounts: Record<string, number>;
}

export interface ResourceDetector {
  resourceId: string;
  name: string;
}

export interface MovieSubject {
  id: string;
  name: string;
  poster: string;
  description: string;
  rating: string | null;
  year: string | null;
  genres: string[];
  isTvShow: boolean;
  totalSeasons: number;
  duration: string | null;
  cast: CastMember[];
  dubs: string[];
  seasonList: SeasonInfo[];
  resourceDetectors: ResourceDetector[];
  blurHash?: string | null;
  averageHue?: string | null;
  backdrop?: string | null;
  provider?: ProviderId | 'tmdb';
}

export interface StreamItem {
  quality: string;
  url: string;
  rawUrl?: string;
  size?: string;
  cookie?: string;
  headers?: Record<string, string>;
  format?: 'hls' | 'dash' | 'mp4';
  playbackMode?: PlaybackMode;
  provider?: PlaybackProviderId;
  requiresCustomHeaders?: boolean;
  expiresAt?: number;
  drm?: {
    licenseServers?: Record<string, string>;
    clearKeys?: Record<string, string>;
  };
}

export interface SubtitleItem {
  id?: string;
  language: string;
  langCode?: string;
  url: string;
  format: 'vtt' | 'srt' | 'ass' | 'hls';
  source?: string;
}

export interface PlayInfo {
  streamList: StreamItem[];
  subTitleList: SubtitleItem[];
  skipIntroStartSec?: number | null;
  skipIntroEndSec?: number | null;
  skipOutroStartSec?: number | null;
  skipOutroEndSec?: number | null;
  resolvedTitle?: string;
  provider?: PlaybackProviderId;
  availability?: 'playable' | 'unavailable';
  unavailableReason?: StructuredPlaybackError;
}

export interface CategorySection {
  title: string;
  type: string;
  items: MovieSubject[];
  deepLink: string;
  rankingListId: string;
}

export interface RankingCategory {
  name: string;
  type: string;
}

export interface HomeFeedResponse {
  sections: CategorySection[];
  items: MovieSubject[];
  categories: RankingCategory[];
  provider: ProviderId;
  categoryId: number;
}

export interface OttPlatform {
  id: string;
  name: string;
  icon: string;
  accentColor: string;
  bgGradient: string;
  watchProviderId?: number;
  networkId?: number;
  companyId?: number;
  castlePlatformId?: number;
}

export interface CountryItem {
  name: string;
  code: string;
  flag?: string | null;
}

export interface UnifiedChannel {
  id: string;
  name: string;
  logo?: string | null;
  category: string;
  streamUrl: string;
  isJioTv?: boolean;
  directKeyId?: string | null;
  directKey?: string | null;
  directCookie?: string | null;
  isDirectWorker?: boolean;
  headers?: Record<string, string> | null;
  drmClearKeys?: Record<string, string> | null;
}

export interface LiveChannelPlayData {
  channel: UnifiedChannel;
  streamUrl: string;
  fallbackUrls: string[];
  format: 'hls' | 'dash' | 'mp4';
  clearKeys?: Record<string, string> | null;
  headers?: Record<string, string>;
  cookieToken?: string;
}

export type MusicSource = 'ytmusic' | 'jiosaavn' | 'gaana' | 'karamoe';

export interface MusicTrack {
  id: string;
  source: MusicSource;
  title: string;
  artist: string;
  album: string;
  artworkUrl: string;
  durationSec: number;
  streamUrl?: string | null;
  lyricsId?: string | null;
  subtitleText?: string | null;
}

export interface MusicPlaylist {
  id: string;
  source: MusicSource;
  title: string;
  subtitle: string;
  artworkUrl: string;
  isAlbum: boolean;
  trackCount: number;
  tracks: MusicTrack[];
}

export interface MusicBrowseItem {
  kind: 'track' | 'playlist';
  track?: MusicTrack;
  playlist?: MusicPlaylist;
}

export interface MusicHomeSection {
  title: string;
  items: MusicBrowseItem[];
}

export interface LrcLine {
  timeMs: number;
  text: string;
}

export interface MusicLyrics {
  plainText: string;
  syncedLines: LrcLine[];
  sourceLabel: string;
}

export interface WatchHistoryItem {
  subjectId: string;
  name: string;
  poster: string;
  isTvShow: boolean;
  season: number;
  episode: number;
  episodeTitle: string;
  positionMs: number;
  durationMs: number;
  provider: ProviderId | 'tmdb';
  updatedAt: number;
}

export type AccentTheme = 'dlix' | 'crimson' | 'rose' | 'cyan' | 'amber' | 'emerald';

export interface AppSettings {
  activeProvider: ProviderId;
  regionIso: string;
  regionCountry: string;
  defaultQuality: 'Auto' | '4K' | '1080p' | '720p' | '480p' | '360p';
  skipIntroEnabled: boolean;
  autoNextEpisode: boolean;
  accentTheme: AccentTheme;
  musicSource: MusicSource;
  subtitleOffsetSec: number;
  subtitleFontSize: number;
  categoryIds: number[];
}

export interface CategoryTabOption {
  id: number;
  label: string;
}
