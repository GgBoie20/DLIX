import React, { useCallback, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { DlixVideoPlayer } from './DlixVideoPlayer';

export const VideoPlayerModal: React.FC = () => {
  const {
    playerSession,
    closePlayer,
    startPlayback,
    switchProviderFromUnavailable,
    settings,
    updateSettings,
    saveHistoryProgress,
  } = useApp();

  const currentSeasonObj = useMemo(() => {
    if (!playerSession) return null;
    return (
      playerSession.subject.seasonList.find((s) => s.season === playerSession.season) ??
      playerSession.subject.seasonList[0] ??
      null
    );
  }, [playerSession]);

  const handleProgress = useCallback(
    (positionSec: number, durationSec: number, immediate: boolean) => {
      if (!playerSession) return;
      saveHistoryProgress(
        {
          subjectId: playerSession.subject.id,
          name: playerSession.subject.name,
          poster: playerSession.subject.poster,
          isTvShow: playerSession.subject.isTvShow,
          season: playerSession.season,
          episode: playerSession.episode,
          episodeTitle: playerSession.episodeTitle,
          positionMs: Math.floor(positionSec * 1000),
          durationMs: Math.floor(durationSec * 1000),
          provider: playerSession.subject.provider ?? settings.activeProvider,
          updatedAt: Date.now(),
        },
        immediate,
      );
    },
    [playerSession, saveHistoryProgress, settings.activeProvider],
  );

  if (!playerSession) return null;

  return (
    <DlixVideoPlayer
      title={playerSession.subject.name}
      subtitleText={
        playerSession.subject.isTvShow
          ? `Season ${playerSession.season} • Episode ${playerSession.episode} — ${playerSession.episodeTitle}`
          : undefined
      }
      isTvShow={playerSession.subject.isTvShow}
      streams={playerSession.playInfo.streamList}
      subtitles={playerSession.playInfo.subTitleList}
      startPositionSec={playerSession.startPositionSec}
      skipIntroStartSec={playerSession.playInfo.skipIntroStartSec}
      skipIntroEndSec={playerSession.playInfo.skipIntroEndSec}
      skipOutroStartSec={playerSession.playInfo.skipOutroStartSec}
      defaultQuality={settings.defaultQuality}
      skipIntroEnabled={settings.skipIntroEnabled}
      autoNextEpisode={settings.autoNextEpisode}
      subtitleOffsetSec={settings.subtitleOffsetSec}
      subtitleFontSize={settings.subtitleFontSize}
      currentSeasonObj={currentSeasonObj}
      currentSeason={playerSession.season}
      currentEpisode={playerSession.episode}
      providerDubs={playerSession.subject.resourceDetectors}
      activeResourceId={playerSession.resourceId}
      activeProvider={playerSession.playInfo.provider ?? playerSession.subject.provider ?? settings.activeProvider}
      unavailableReason={playerSession.playInfo.unavailableReason}
      onSwitchProvider={switchProviderFromUnavailable}
      onSelectEpisode={(episode, episodeTitle) => {
        void startPlayback({
          subject: playerSession.subject,
          season: playerSession.season,
          episode,
          episodeTitle,
          resourceId: playerSession.resourceId,
          resumeIfSaved: true,
        });
      }}
      onSelectProviderDub={(resourceId) => {
        void startPlayback({
          subject: playerSession.subject,
          season: playerSession.season,
          episode: playerSession.episode,
          episodeTitle: playerSession.episodeTitle,
          resourceId,
          resumeIfSaved: true,
        });
      }}
      onToggleSkipIntro={(enabled) => updateSettings({ skipIntroEnabled: enabled })}
      onToggleAutoNextEpisode={(enabled) => updateSettings({ autoNextEpisode: enabled })}
      onUpdateSubtitleOffset={(offsetSec) => updateSettings({ subtitleOffsetSec: offsetSec })}
      onUpdateSubtitleFontSize={(fontSize) => updateSettings({ subtitleFontSize: fontSize })}
      onProgress={handleProgress}
      onClose={closePlayer}
    />
  );
};
