import { useSubLensStore } from '@/stores/useSubLensStore';

/**
 * Headless Hooks matching docs/CONTRACT.md.
 * All UI Shells (Baseline + Phase 2 showrooms) consume ONLY these hooks and <VideoStage />.
 */

export function usePlaybackTime(): number {
  return useSubLensStore((s) => s.playbackTimeSec);
}

export function usePlayer() {
  const state = useSubLensStore((s) => s.player);
  const siblingVideos = useSubLensStore((s) => s.siblingVideos);
  const openFile = useSubLensStore((s) => s.openFile);
  const openPrevEpisode = useSubLensStore((s) => s.openPrevEpisode);
  const openNextEpisode = useSubLensStore((s) => s.openNextEpisode);
  const togglePlay = useSubLensStore((s) => s.togglePlay);
  const play = useSubLensStore((s) => s.play);
  const pause = useSubLensStore((s) => s.pause);
  const seek = useSubLensStore((s) => s.seek);
  const seekRelative = useSubLensStore((s) => s.seekRelative);
  const setVolume = useSubLensStore((s) => s.setVolume);
  const toggleMute = useSubLensStore((s) => s.toggleMute);
  const setPlaybackRate = useSubLensStore((s) => s.setPlaybackRate);
  const selectAudioTrack = useSubLensStore((s) => s.selectAudioTrack);
  const selectSubtitleTrack = useSubLensStore((s) => s.selectSubtitleTrack);
  const toggleFullscreen = useSubLensStore((s) => s.toggleFullscreen);
  const captureCurrentFrame = useSubLensStore((s) => s.captureCurrentFrame);

  return {
    state,
    siblingVideos,
    openFile,
    openPrevEpisode,
    openNextEpisode,
    togglePlay,
    play,
    pause,
    seek,
    seekRelative,
    setVolume,
    toggleMute,
    setPlaybackRate,
    selectAudioTrack,
    selectSubtitleTrack,
    toggleFullscreen,
    captureCurrentFrame,
  };
}

export function useSubtitles() {
  const cues = useSubLensStore((s) => s.cues);
  const activeCueIndex = useSubLensStore((s) => s.activeCueIndex);
  const activeCue = activeCueIndex >= 0 ? cues[activeCueIndex] ?? null : null;
  const displayMode = useSubLensStore((s) => s.displayMode);
  const furiganaMode = useSubLensStore((s) => s.furiganaMode);
  const renderTrack = useSubLensStore((s) => s.renderTrack);
  const subOffsetSec = useSubLensStore((s) => s.subOffsetSec);
  const isLoopingCue = useSubLensStore((s) => s.isLoopingCue);
  const autoPauseEnabled = useSubLensStore((s) => s.autoPauseEnabled);
  const selection = useSubLensStore((s) => s.selection);
  const dictResult = useSubLensStore((s) => s.dictResult);
  const dictLoading = useSubLensStore((s) => s.dictLoading);
  const isTokenizingJa = useSubLensStore((s) => s.isTokenizingJa);
  const isExtractingMkvSub = useSubLensStore((s) => s.isExtractingMkvSub);
  const isSyncingSub = useSubLensStore((s) => s.isSyncingSub);
  const subtitleCandidates = useSubLensStore((s) => s.subtitleCandidates);
  const embeddedSubTracks = useSubLensStore((s) => s.embeddedSubTracks);
  const activeSubtitlePath = useSubLensStore((s) => s.activeSubtitlePath);
  const activeSubtitleLabel = useSubLensStore((s) => s.activeSubtitleLabel);

  const loadExternalSubtitle = useSubLensStore((s) => s.loadExternalSubtitle);
  const loadEmbeddedSubtitle = useSubLensStore((s) => s.loadEmbeddedSubtitle);
  const cycleDisplayMode = useSubLensStore((s) => s.cycleDisplayMode);
  const setDisplayMode = useSubLensStore((s) => s.setDisplayMode);
  const setFuriganaMode = useSubLensStore((s) => s.setFuriganaMode);
  const setRenderTrack = useSubLensStore((s) => s.setRenderTrack);
  const adjustSubOffset = useSubLensStore((s) => s.adjustSubOffset);
  const setSubOffset = useSubLensStore((s) => s.setSubOffset);
  const resetSubOffset = useSubLensStore((s) => s.resetSubOffset);
  const autoSyncSubtitles = useSubLensStore((s) => s.autoSyncSubtitles);
  const alignSubToCue = useSubLensStore((s) => s.alignSubToCue);
  const toggleAutoPause = useSubLensStore((s) => s.toggleAutoPause);
  const jumpToCue = useSubLensStore((s) => s.jumpToCue);
  const jumpPrevCue = useSubLensStore((s) => s.jumpPrevCue);
  const jumpNextCue = useSubLensStore((s) => s.jumpNextCue);
  const replayCurrentCue = useSubLensStore((s) => s.replayCurrentCue);
  const toggleLoopCurrentCue = useSubLensStore((s) => s.toggleLoopCurrentCue);
  const selectWord = useSubLensStore((s) => s.selectWord);
  const selectPhrase = useSubLensStore((s) => s.selectPhrase);
  const selectSentence = useSubLensStore((s) => s.selectSentence);
  const clearSelection = useSubLensStore((s) => s.clearSelection);

  return {
    cues,
    activeCue,
    activeCueIndex,
    displayMode,
    furiganaMode,
    renderTrack,
    subOffsetSec,
    isLoopingCue,
    autoPauseEnabled,
    selection,
    dictResult,
    dictLoading,
    isTokenizingJa,
    isExtractingMkvSub,
    isSyncingSub,
    subtitleCandidates,
    embeddedSubTracks,
    activeSubtitlePath,
    activeSubtitleLabel,
    loadExternalSubtitle,
    loadEmbeddedSubtitle,
    cycleDisplayMode,
    setDisplayMode,
    setFuriganaMode,
    setRenderTrack,
    adjustSubOffset,
    setSubOffset,
    resetSubOffset,
    autoSyncSubtitles,
    alignSubToCue,
    toggleAutoPause,
    jumpToCue,
    jumpPrevCue,
    jumpNextCue,
    replayCurrentCue,
    toggleLoopCurrentCue,
    selectWord,
    selectPhrase,
    selectSentence,
    clearSelection,
  };
}

export function useCompanion() {
  const models = useSubLensStore((s) => s.models);
  const selectedModel = useSubLensStore((s) => s.selectedModel);
  const messages = useSubLensStore((s) => s.messages);
  const isStreaming = useSubLensStore((s) => s.isStreaming);
  const presets = useSubLensStore((s) => s.presets);
  const includeFrameByDefault = useSubLensStore((s) => s.includeFrameByDefault);
  const sessionId = useSubLensStore((s) => s.sessionId);
  const agyAvailable = useSubLensStore((s) => s.agyAvailable);
  const agyVersion = useSubLensStore((s) => s.agyVersion);
  const aiStatus = useSubLensStore((s) => s.aiStatus);
  const aiChecking = useSubLensStore((s) => s.aiChecking);

  const setSelectedModel = useSubLensStore((s) => s.setSelectedModel);
  const setIncludeFrameByDefault = useSubLensStore(
    (s) => s.setIncludeFrameByDefault,
  );
  const refreshAiStatus = useSubLensStore((s) => s.refreshAiStatus);
  const saveAiConfig = useSubLensStore((s) => s.saveAiConfig);
  const testAiConnection = useSubLensStore((s) => s.testAiConnection);
  const askPreset = useSubLensStore((s) => s.askPreset);
  const askCustom = useSubLensStore((s) => s.askCustom);
  const abort = useSubLensStore((s) => s.abortAi);
  const resetEpisodeSession = useSubLensStore((s) => s.resetEpisodeSession);
  const recallMessage = useSubLensStore((s) => s.recallMessage);

  return {
    models,
    selectedModel,
    messages,
    isStreaming,
    presets,
    includeFrameByDefault,
    sessionId,
    agyAvailable,
    agyVersion,
    aiStatus,
    aiChecking,
    setSelectedModel,
    setIncludeFrameByDefault,
    refreshAiStatus,
    saveAiConfig,
    testAiConnection,
    askPreset,
    askCustom,
    abort,
    resetEpisodeSession,
    recallMessage,
  };
}

export function useLibrary() {
  const recentHistory = useSubLensStore((s) => s.recentHistory);
  const historyByPath = useSubLensStore((s) => s.historyByPath);
  const notes = useSubLensStore((s) => s.notes);
  const storageDataDir = useSubLensStore((s) => s.storageDataDir);
  const saveNoteFromSelection = useSubLensStore((s) => s.saveNoteFromSelection);
  const deleteNote = useSubLensStore((s) => s.deleteNote);
  const jumpToNote = useSubLensStore((s) => s.jumpToNote);
  const refreshLibrary = useSubLensStore((s) => s.refreshLibrary);

  return {
    recentHistory,
    historyByPath,
    notes,
    storageDataDir,
    saveNoteFromSelection,
    deleteNote,
    jumpToNote,
    refreshLibrary,
  };
}

export function useExplorer() {
  const rootPath = useSubLensStore((s) => s.explorerRoot);
  const entriesByDir = useSubLensStore((s) => s.explorerCache);
  const expandedDirs = useSubLensStore((s) => s.expandedDirs);
  const showHiddenFiles = useSubLensStore((s) => s.showHiddenFiles);
  const sortMode = useSubLensStore((s) => s.prefs.explorerSortMode);
  const sortDir = useSubLensStore((s) => s.prefs.explorerSortDir);
  const manualOrderByDir = useSubLensStore((s) => s.prefs.manualOrderByDir);
  const error = useSubLensStore((s) => s.explorerError);
  const openFolder = useSubLensStore((s) => s.openFolder);
  const toggleDir = useSubLensStore((s) => s.toggleDir);
  const refreshDir = useSubLensStore((s) => s.refreshDir);
  const toggleShowHiddenFiles = useSubLensStore((s) => s.toggleShowHiddenFiles);
  const setSort = useSubLensStore((s) => s.setExplorerSort);
  const reorderDir = useSubLensStore((s) => s.reorderDirEntries);
  const revealInExplorer = useSubLensStore((s) => s.revealInExplorer);
  const renameEntry = useSubLensStore((s) => s.renameEntry);
  const trashEntry = useSubLensStore((s) => s.trashEntry);
  const openSystemPath = useSubLensStore((s) => s.openSystemPath);

  return {
    rootPath,
    entriesByDir,
    expandedDirs,
    showHiddenFiles,
    sortMode,
    sortDir,
    manualOrderByDir,
    error,
    openFolder,
    toggleDir,
    refreshDir,
    toggleShowHiddenFiles,
    setSort,
    reorderDir,
    revealInExplorer,
    renameEntry,
    trashEntry,
    openSystemPath,
  };
}

export function usePrefs() {
  const prefs = useSubLensStore((s) => s.prefs);
  const updatePrefs = useSubLensStore((s) => s.updatePrefs);
  const resetPrefKey = useSubLensStore((s) => s.resetPrefKey);
  const setKeybinding = useSubLensStore((s) => s.setKeybinding);
  const resetKeybinding = useSubLensStore((s) => s.resetKeybinding);
  const applyKeybindingPreset = useSubLensStore((s) => s.applyKeybindingPreset);
  const resetAllPrefs = useSubLensStore((s) => s.resetAllPrefs);

  return {
    prefs,
    updatePrefs,
    resetPrefKey,
    setKeybinding,
    resetKeybinding,
    applyKeybindingPreset,
    resetAllPrefs,
  };
}

export function useRemoteCompanion() {
  const runtimeMode = useSubLensStore((s) => s.runtimeMode);
  const remoteHostname = useSubLensStore((s) => s.remoteHostname);
  const remoteAuthRequired = useSubLensStore((s) => s.remoteAuthRequired);
  const remoteAuthError = useSubLensStore((s) => s.remoteAuthError);
  const remoteHiddenUnlocked = useSubLensStore((s) => s.remoteHiddenUnlocked);
  const powerStatus = useSubLensStore((s) => s.powerStatus);
  const submitRemotePin = useSubLensStore((s) => s.submitRemotePin);
  const unlockRemoteHidden = useSubLensStore((s) => s.unlockRemoteHidden);
  const lockRemoteHidden = useSubLensStore((s) => s.lockRemoteHidden);
  const refreshPowerStatus = useSubLensStore((s) => s.refreshPowerStatus);
  const sendPowerAction = useSubLensStore((s) => s.sendPowerAction);

  return {
    runtimeMode,
    remoteHostname,
    remoteAuthRequired,
    remoteAuthError,
    remoteHiddenUnlocked,
    powerStatus,
    submitRemotePin,
    unlockRemoteHidden,
    lockRemoteHidden,
    refreshPowerStatus,
    sendPowerAction,
  };
}
