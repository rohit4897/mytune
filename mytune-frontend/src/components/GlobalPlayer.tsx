import { useState, useEffect, useRef, useMemo } from 'react';
import hotToast from 'react-hot-toast';
import { usePlayer } from '../context/PlayerContext';
import type { Track } from '../context/PlayerContext';
import { supabase } from '../lib/supabase';
import { downloadAndCacheTrack } from '../lib/offlineCache';
import { ambientMixer, type AmbientPreset } from '../lib/ambientMixer';

export default function GlobalPlayer() {
  const {
    currentTrack,
    queue,
    queueIndex,
    isPlaying,
    isLoading,
    progress,
    duration,
    toggle,
    next,
    prev,
    seek,
    isShuffle,
    toggleShuffle,
    repeatMode,
    toggleRepeatMode,
    playbackEngine,
    lyrics,
    syncedLyrics,
    lyricsLoading,
    lyricsMode,
    setLyricsMode,
    hasAltLyrics,
    hasRomanLyrics,
    sleepTimerEndsAt,
    sleepOnTrackEnd,
    setSleepTimer,
    jumpToQueueIndex,
    removeFromQueue,
  } = usePlayer();

  const [showPlaylistMenu, setShowPlaylistMenu] = useState(false);
  const [pendingTrack, setPendingTrack] = useState<Track | null>(null);
  const [userPlaylists, setUserPlaylists] = useState<any[]>([]);
  const [showNowPlaying, setShowNowPlaying] = useState(false);
  const [closing, setClosing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [panelTab, setPanelTab] = useState<'lyrics' | 'queue'>('lyrics');
  const [showSleepMenu, setShowSleepMenu] = useState(false);
  const [sleepNow, setSleepNow] = useState(Date.now());
  const [ambientPreset, setAmbientPreset] = useState<AmbientPreset>(ambientMixer.getPreset());
  const [vinylMode, setVinylMode] = useState(false);
  const touchStartYRef = useRef<number | null>(null);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    return ambientMixer.subscribe(() => setAmbientPreset(ambientMixer.getPreset()));
  }, []);

  const cycleAmbient = () => {
    const order: AmbientPreset[] = ['off', 'rain', 'vinyl', 'night'];
    const nextPreset = order[(order.indexOf(ambientPreset) + 1) % order.length];
    ambientMixer.setPreset(nextPreset);
    const names: Record<AmbientPreset, string> = {
      off: 'Focus ambient sound off',
      rain: 'Soft Rain focus sound on 🌧️',
      vinyl: 'Warm Vinyl focus sound on 📻',
      night: 'Night Chill focus sound on 🌙',
    };
    hotToast(names[nextPreset]);
  };

  const loadPlaylists = async () => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data, error } = await supabase
      .from('playlists')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });
    if (!error && data) setUserPlaylists(data);
  };

  useEffect(() => {
    const handler = (e: Event) => {
      const track = (e as CustomEvent<Track>).detail;
      setPendingTrack(track);
      loadPlaylists();
      setShowPlaylistMenu(true);
    };
    const openHandler = () => {
      setClosing(false);
      setShowNowPlaying(true);
    };
    window.addEventListener('mytune:add-to-playlist', handler);
    window.addEventListener('mytune:open-now-playing', openHandler);
    return () => {
      window.removeEventListener('mytune:add-to-playlist', handler);
      window.removeEventListener('mytune:open-now-playing', openHandler);
    };
  }, []);

  useEffect(() => {
    if (!sleepTimerEndsAt) return;
    setSleepNow(Date.now());
    const id = setInterval(() => setSleepNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [sleepTimerEndsAt]);

  const activeLyricIndex = useMemo(() => {
    if (!syncedLyrics || syncedLyrics.length === 0) return -1;
    let active = -1;
    for (let i = 0; i < syncedLyrics.length; i++) {
      if (progress >= syncedLyrics[i].time - 0.15) active = i;
      else break;
    }
    return active;
  }, [syncedLyrics, progress]);

  useEffect(() => {
    if (showNowPlaying && panelTab === 'lyrics' && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIndex, showNowPlaying, panelTab]);

  const addToPlaylist = async (playlistId: string) => {
    const { data: { user } } = await supabase.auth.getUser();
    const track = pendingTrack || currentTrack;
    if (!user || !track) return;
    try {
      const { error } = await supabase.from('playlist_tracks').insert({
        playlist_id: playlistId,
        user_id: user.id,
        track_id: track.id,
        title: track.title,
        artist: track.artist,
        cover_url: track.cover_url,
        preview_url: track.preview_url,
      });
      if (error) throw error;
      hotToast.success('Added to playlist ✓');
    } catch (err: any) {
      hotToast.error(err?.message || 'Failed to add to playlist');
    }
    setShowPlaylistMenu(false);
    setPendingTrack(null);
  };

  const handleDownload = async (track: Track) => {
    if (downloading) return;
    setDownloading(true);
    try {
      const result = await downloadAndCacheTrack(track);
      hotToast.success(result === 'downloaded' ? 'Saved for offline & downloaded ✓' : 'Opened audio stream');
    } catch {
      hotToast.error('Download failed');
    } finally {
      setDownloading(false);
    }
  };

  const openNowPlaying = () => {
    setClosing(false);
    setShowNowPlaying(true);
  };

  const closeNowPlaying = () => {
    setClosing(true);
    setShowSleepMenu(false);
    setTimeout(() => { setShowNowPlaying(false); setClosing(false); }, 280);
  };

  const handleShareCurrentTrack = async () => {
    if (!currentTrack) return;
    const text = `Listening to ${currentTrack.title} by ${currentTrack.artist} on MyTune 🎧`;
    try {
      if (navigator.share) {
        await navigator.share({ title: currentTrack.title, text });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        hotToast.success('Track info copied!');
      }
    } catch {}
  };

  if (!currentTrack) return null;

  const pct = duration > 0 ? Math.min(100, Math.max(0, (progress / duration) * 100)) : 0;
  const fmt = (t: number) => !Number.isFinite(t) || t < 0 ? '0:00' : `${Math.floor(t / 60)}:${Math.floor(t % 60).toString().padStart(2, '0')}`;
  const isFullTrack =
    playbackEngine === 'youtube' ||
    currentTrack.source === 'youtube' ||
    currentTrack.source === 'audius' ||
    currentTrack.source === 'custom' ||
    currentTrack.id.startsWith('yt-') ||
    currentTrack.id.startsWith('audius-') ||
    currentTrack.id.startsWith('custom-') ||
    duration > 45;

  const sleepRemainingSec = sleepTimerEndsAt ? Math.max(0, Math.ceil((sleepTimerEndsAt - sleepNow) / 1000)) : 0;
  const sleepActive = Boolean(sleepTimerEndsAt || sleepOnTrackEnd);

  return (
    <>
      {/* Add to Playlist bottom sheet */}
      {showPlaylistMenu && (
        <div className="fixed inset-0 z-[250] flex items-end" onClick={() => { setShowPlaylistMenu(false); setPendingTrack(null); }}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-md" />
          <div
            className="relative w-full max-w-lg mx-auto rounded-t-3xl p-6 flex flex-col gap-4 z-10"
            style={{
              background: 'rgba(16, 14, 24, 0.92)',
              backdropFilter: 'blur(32px) saturate(180%)',
              WebkitBackdropFilter: 'blur(32px) saturate(180%)',
              border: '1px solid rgba(255,255,255,0.1)',
              borderBottom: 'none',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-white/20 rounded-full mx-auto -mt-1 mb-1" />
            <h3 className="text-lg font-black text-white">Add to Playlist</h3>
            <p className="text-white/40 text-sm -mt-2 truncate">{(pendingTrack || currentTrack)?.title}</p>

            {userPlaylists.length === 0 ? (
              <p className="text-white/30 text-sm py-4 text-center">No playlists yet. Create one in the Library tab!</p>
            ) : (
              <div className="flex flex-col gap-2 max-h-56 overflow-y-auto inner-scroll">
                {userPlaylists.map(pl => (
                  <button
                    key={pl.id}
                    onClick={() => addToPlaylist(pl.id)}
                    className="flex items-center gap-3 p-3 rounded-2xl glass-card text-left active:scale-95 transition-transform"
                  >
                    <span className="material-symbols-outlined text-[#D2EA7C] text-xl" style={{ fontVariationSettings: "'FILL' 1" }}>queue_music</span>
                    <span className="text-white font-semibold text-sm truncate">{pl.name}</span>
                  </button>
                ))}
              </div>
            )}

            <button onClick={() => { setShowPlaylistMenu(false); setPendingTrack(null); }}
              className="w-full py-3 rounded-full glass text-white/60 font-bold text-sm mt-1">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Sleep Timer bottom sheet */}
      {showSleepMenu && (
        <div className="fixed inset-0 z-[260] flex items-end" onClick={() => setShowSleepMenu(false)}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-md" />
          <div
            className="relative w-full max-w-lg mx-auto rounded-t-3xl p-6 flex flex-col gap-3 z-10"
            style={{
              background: 'rgba(16, 14, 24, 0.95)',
              backdropFilter: 'blur(32px) saturate(180%)',
              border: '1px solid rgba(255,255,255,0.1)',
              borderBottom: 'none',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-white/20 rounded-full mx-auto -mt-1 mb-1" />
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-black text-white flex items-center gap-2">
                <span className="material-symbols-outlined text-[#D2EA7C]">bedtime</span>
                Sleep Timer
              </h3>
              {sleepActive && (
                <span className="text-xs font-bold text-[#D2EA7C]">
                  {sleepOnTrackEnd ? 'End of track' : fmt(sleepRemainingSec)}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2.5 mt-1">
              {[15, 30, 45, 60].map(mins => (
                <button
                  key={mins}
                  onClick={() => { setSleepTimer(mins); setShowSleepMenu(false); }}
                  className="py-3 rounded-2xl glass-card text-white font-bold text-sm hover:border-[#D2EA7C]/50 active:scale-95 transition-all"
                >
                  {mins} minutes
                </button>
              ))}
              <button
                onClick={() => { setSleepTimer('track_end'); setShowSleepMenu(false); }}
                className="py-3 rounded-2xl glass-card text-white font-bold text-sm hover:border-[#D2EA7C]/50 active:scale-95 transition-all col-span-2"
              >
                End of current track
              </button>
              {sleepActive && (
                <button
                  onClick={() => { setSleepTimer(null); setShowSleepMenu(false); }}
                  className="py-3 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-300 font-bold text-sm col-span-2"
                >
                  Turn Off Sleep Timer
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Full-Screen Now Playing Modal ───────────────────────── */}
      {showNowPlaying && (
        <div
          className={`fixed inset-0 z-[200] flex flex-col ${closing ? 'now-playing-exit' : 'now-playing-enter'}`}
          style={{
            background: '#06060a',
          }}
          onTouchStart={(e) => {
            touchStartYRef.current = e.touches[0]?.clientY ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchStartYRef.current === null) return;
            const endY = e.changedTouches[0]?.clientY ?? touchStartYRef.current;
            if (endY - touchStartYRef.current > 110) {
              closeNowPlaying();
            }
            touchStartYRef.current = null;
          }}
        >
          {/* Ambient blurred album art background */}
          <div
            className="absolute inset-0 bg-cover bg-center transition-all duration-700"
            style={{
              backgroundImage: `url(${currentTrack.cover_url})`,
              filter: 'blur(72px) brightness(0.24) saturate(2.1)',
              transform: 'scale(1.15)',
            }}
          />
          {/* Dark gradient scrim */}
          <div className="absolute inset-0 bg-gradient-to-b from-black/50 via-black/25 to-[#06060a]/95" />

          {/* Content */}
          <div className="relative z-10 flex flex-col h-full max-w-xl w-full mx-auto px-6 pt-safe-top pb-safe-bottom" style={{ paddingTop: 'max(env(safe-area-inset-top), 14px)', paddingBottom: 'max(env(safe-area-inset-bottom), 20px)' }}>
            {/* Swipe handle */}
            <div className="w-10 h-1 bg-white/25 rounded-full mx-auto mb-3 flex-shrink-0" />

            {/* Top bar */}
            <div className="flex items-center justify-between mb-4 flex-shrink-0">
              <button onClick={closeNowPlaying} className="w-10 h-10 flex items-center justify-center rounded-full glass">
                <span className="material-symbols-outlined text-white text-xl">keyboard_arrow_down</span>
              </button>
              <div className="flex flex-col items-center gap-0.5">
                <span className="text-white/45 text-[10px] font-bold uppercase tracking-widest">Now Playing</span>
                <span className={`text-[10px] font-extrabold px-2.5 py-0.5 rounded-full ${isFullTrack ? 'bg-[#C8F560]/20 text-[#C8F560] border border-[#C8F560]/25' : 'bg-white/10 text-white/65'}`}>
                  {isFullTrack ? 'FULL TRACK' : '30S PREVIEW'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={cycleAmbient}
                  className={`w-10 h-10 flex items-center justify-center rounded-full border transition-colors ${ambientPreset !== 'off' ? 'bg-[#C8F560]/20 border-[#C8F560]/40 text-[#C8F560]' : 'glass text-white'}`}
                  title="Peaceful Focus Sound"
                >
                  <span className="material-symbols-outlined text-xl">spa</span>
                </button>
                <button
                  onClick={() => setShowSleepMenu(true)}
                  className={`w-10 h-10 flex items-center justify-center rounded-full border transition-colors ${sleepActive ? 'bg-[#C8F560]/20 border-[#C8F560]/40 text-[#C8F560]' : 'glass text-white'}`}
                  title="Sleep Timer"
                >
                  <span className="material-symbols-outlined text-xl">bedtime</span>
                </button>
                <button
                  onClick={() => { setPendingTrack(currentTrack); loadPlaylists(); setShowPlaylistMenu(true); }}
                  className="w-10 h-10 flex items-center justify-center rounded-full glass"
                  title="Add to playlist"
                >
                  <span className="material-symbols-outlined text-white text-xl" style={{ fontVariationSettings: "'FILL' 0" }}>playlist_add</span>
                </button>
              </div>
            </div>

            {/* Album art / Vinyl Mode toggle */}
            <div className="flex justify-center mb-4 sm:mb-5 flex-shrink-0">
              <button
                type="button"
                onClick={() => setVinylMode(v => !v)}
                className={`relative w-44 h-44 sm:w-56 sm:h-56 overflow-hidden shadow-2xl transition-all duration-500 ${
                  vinylMode ? 'rounded-full p-2 bg-gradient-to-br from-white/15 to-black/60' : 'rounded-3xl'
                }`}
                style={{
                  boxShadow: isPlaying
                    ? '0 24px 80px rgba(200,245,96,0.18), 0 0 0 1px rgba(255,255,255,0.12)'
                    : '0 24px 80px rgba(0,0,0,0.65), 0 0 0 1px rgba(255,255,255,0.08)',
                }}
                title="Tap to switch between Cover and Vinyl view"
              >
                <img
                  src={currentTrack.cover_url}
                  alt={currentTrack.title}
                  className={`w-full h-full object-cover transition-all ${
                    vinylMode
                      ? `rounded-full ${isPlaying ? 'vinyl-spin' : 'vinyl-spin-paused'}`
                      : ''
                  }`}
                />
                {vinylMode && (
                  <div className="absolute inset-0 m-auto w-10 h-10 rounded-full bg-[#06060a] border-2 border-white/25 shadow-inner pointer-events-none" />
                )}
              </button>
            </div>

            {/* Track info + Share + Download */}
            <div className="flex items-start justify-between mb-3 sm:mb-4 flex-shrink-0 gap-2">
              <div className="flex-1 min-w-0">
                <h2 className="text-white text-xl sm:text-2xl font-black leading-tight truncate">{currentTrack.title}</h2>
                <p className="text-white/55 text-sm sm:text-base font-semibold truncate mt-0.5">{currentTrack.artist}</p>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  onClick={handleShareCurrentTrack}
                  className="w-10 h-10 flex items-center justify-center rounded-full glass"
                  title="Share track"
                >
                  <span className="material-symbols-outlined text-white/75 text-xl">share</span>
                </button>
                <button
                  onClick={() => handleDownload(currentTrack)}
                  disabled={downloading}
                  className="w-10 h-10 flex items-center justify-center rounded-full glass disabled:opacity-50"
                  title="Download & save offline"
                >
                  <span className="material-symbols-outlined text-white/75 text-xl" style={{ fontVariationSettings: "'FILL' 0" }}>
                    {downloading ? 'hourglass_top' : 'download'}
                  </span>
                </button>
              </div>
            </div>

            {/* Progress bar */}
            <div className="mb-1 flex-shrink-0">
              <div className="w-full relative h-5 flex items-center group cursor-pointer">
                <div className="absolute left-0 right-0 h-1 bg-white/15 rounded-full pointer-events-none" />
                <div className="absolute left-0 h-1 rounded-full bg-[#D2EA7C] pointer-events-none" style={{ width: `${pct}%` }} />
                <div
                  className="absolute h-3.5 w-3.5 bg-white rounded-full pointer-events-none shadow-md"
                  style={{ left: `calc(${pct}% - 7px)` }}
                />
                <input
                  type="range"
                  min="0"
                  max={duration || 100}
                  value={progress || 0}
                  onChange={(e) => seek(Number(e.target.value))}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer m-0 z-10 touch-none"
                />
              </div>
              <div className="flex justify-between text-white/40 text-xs font-semibold mt-1">
                <span>{fmt(progress)}</span>
                <span>{fmt(duration)}</span>
              </div>
            </div>

            {/* Main controls */}
            <div className="flex items-center justify-between mt-1 mb-4 flex-shrink-0">
              <button onClick={toggleShuffle} className={`p-2 transition-colors ${isShuffle ? 'text-[#D2EA7C]' : 'text-white/40'}`}>
                <span className="material-symbols-outlined text-2xl">shuffle</span>
              </button>

              <button onClick={prev} className="p-2 text-white/80 active:text-white transition-colors">
                <span className="material-symbols-outlined text-4xl" style={{ fontVariationSettings: "'FILL' 1" }}>skip_previous</span>
              </button>

              <button
                onClick={toggle}
                className="w-16 h-16 rounded-full flex items-center justify-center shadow-2xl active:scale-90 transition-transform"
                style={{ background: '#D2EA7C', boxShadow: '0 8px 32px rgba(210,234,124,0.4)' }}
              >
                {isLoading && !isPlaying ? (
                  <div className="w-7 h-7 border-[3px] border-black/80 border-t-transparent rounded-full animate-spin" />
                ) : (
                  <span className="material-symbols-outlined text-black text-4xl" style={{ fontVariationSettings: "'FILL' 1" }}>
                    {isPlaying ? 'pause' : 'play_arrow'}
                  </span>
                )}
              </button>

              <button onClick={() => next(true)} className="p-2 text-white/80 active:text-white transition-colors">
                <span className="material-symbols-outlined text-4xl" style={{ fontVariationSettings: "'FILL' 1" }}>skip_next</span>
              </button>

              <button onClick={toggleRepeatMode} className={`p-2 transition-colors ${repeatMode !== 'off' ? 'text-[#D2EA7C]' : 'text-white/40'}`}>
                <span className="material-symbols-outlined text-2xl">
                  {repeatMode === 'one' ? 'repeat_one' : 'repeat'}
                </span>
              </button>
            </div>

            {/* Lyrics / Up Next Panel */}
            <div
              className="flex-1 rounded-2xl overflow-hidden flex flex-col min-h-[130px]"
              style={{
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <div className="px-3 pt-2.5 pb-2 flex items-center gap-2 border-b border-white/5">
                <button
                  onClick={() => setPanelTab('lyrics')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider transition-colors ${panelTab === 'lyrics' ? 'bg-[#D2EA7C] text-black' : 'text-white/50 hover:text-white'}`}
                >
                  <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>lyrics</span>
                  Lyrics
                </button>
                <button
                  onClick={() => setPanelTab('queue')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider transition-colors ${panelTab === 'queue' ? 'bg-[#D2EA7C] text-black' : 'text-white/50 hover:text-white'}`}
                >
                  <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>queue_music</span>
                  Up Next ({queue.length})
                </button>
                {panelTab === 'lyrics' && hasAltLyrics && !lyricsLoading && (
                  <div className="ml-auto flex items-center gap-1 bg-black/30 rounded-full p-0.5 border border-white/10">
                    <button
                      onClick={() => setLyricsMode('en')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-colors ${lyricsMode === 'en' ? 'bg-[#D2EA7C] text-black' : 'text-white/55 hover:text-white'}`}
                      title="English lyrics"
                    >
                      EN
                    </button>
                    {hasRomanLyrics && (
                      <button
                        onClick={() => setLyricsMode('roman')}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-colors ${lyricsMode === 'roman' ? 'bg-[#D2EA7C] text-black' : 'text-white/55 hover:text-white'}`}
                        title="Romanized (English letters)"
                      >
                        ABC
                      </button>
                    )}
                    <button
                      onClick={() => setLyricsMode('original')}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-colors ${lyricsMode === 'original' ? 'bg-[#D2EA7C] text-black' : 'text-white/55 hover:text-white'}`}
                      title="Original language"
                    >
                      Orig
                    </button>
                  </div>
                )}
                {lyricsLoading && panelTab === 'lyrics' && (
                  <div className="w-3 h-3 border-2 border-[#D2EA7C] border-t-transparent rounded-full animate-spin ml-auto" />
                )}
              </div>

              <div className="flex-1 overflow-y-auto inner-scroll px-4 py-3">
                {panelTab === 'queue' ? (
                  queue.length === 0 ? (
                    <p className="text-white/30 text-sm text-center py-6">Queue is empty</p>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {queue.map((qTrack, idx) => {
                        const isCur = idx === queueIndex;
                        return (
                          <div
                            key={`${qTrack.id}-${idx}`}
                            onClick={() => jumpToQueueIndex(idx)}
                            className={`flex items-center gap-3 p-2 rounded-xl cursor-pointer transition-colors ${isCur ? 'bg-[#D2EA7C]/15' : 'hover:bg-white/5'}`}
                          >
                            <img src={qTrack.cover_url} alt="" className="w-10 h-10 rounded-lg object-cover flex-shrink-0" />
                            <div className="flex-1 min-w-0">
                              <p className={`text-sm font-bold truncate ${isCur ? 'text-[#D2EA7C]' : 'text-white'}`}>{qTrack.title}</p>
                              <p className="text-xs text-white/45 truncate">{qTrack.artist}</p>
                            </div>
                            {queue.length > 1 && (
                              <button
                                onClick={(e) => { e.stopPropagation(); removeFromQueue(idx); }}
                                className="p-1 text-white/30 hover:text-red-400"
                                title="Remove from queue"
                              >
                                <span className="material-symbols-outlined text-base">close</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : lyricsLoading ? (
                  <div className="h-full flex flex-col items-center justify-center gap-2 py-4">
                    <div className="w-6 h-6 border-2 border-[#D2EA7C] border-t-transparent rounded-full animate-spin" />
                    <p className="text-white/30 text-xs font-semibold">Fetching lyrics…</p>
                  </div>
                ) : syncedLyrics ? (
                  <div className="flex flex-col gap-2 py-1">
                    {syncedLyrics.map((line, i) => {
                      const isActive = i === activeLyricIndex;
                      return (
                        <button
                          key={`${line.time}-${i}`}
                          ref={isActive ? activeLyricRef : null}
                          onClick={() => seek(line.time)}
                          className={`text-left transition-all duration-200 leading-relaxed ${
                            isActive
                              ? 'text-[#D2EA7C] font-extrabold text-base scale-[1.01]'
                              : i < activeLyricIndex
                                ? 'text-white/35 text-sm font-medium'
                                : 'text-white/65 text-sm font-medium hover:text-white'
                          }`}
                        >
                          {line.text}
                        </button>
                      );
                    })}
                  </div>
                ) : lyrics ? (
                  <p className="text-white/85 text-sm leading-7 font-medium whitespace-pre-wrap">{lyrics}</p>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center gap-2 py-4">
                    <span className="material-symbols-outlined text-white/10 text-5xl" style={{ fontVariationSettings: "'FILL' 1" }}>lyrics</span>
                    <p className="text-white/25 text-sm font-semibold text-center">No lyrics found for this track</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Floating Glass Pill Mini Player ─────────────────────── */}
      <div
        className="fixed bottom-[70px] md:bottom-3 left-2.5 md:left-[17rem] right-2.5 md:right-4 z-[60] flex flex-col overflow-hidden rounded-2xl cursor-pointer shadow-2xl"
        style={{
          background: 'rgba(14, 14, 22, 0.84)',
          backdropFilter: 'blur(32px) saturate(200%)',
          WebkitBackdropFilter: 'blur(32px) saturate(200%)',
          border: '1px solid rgba(255,255,255,0.11)',
          boxShadow: '0 12px 36px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.08)',
        }}
      >
        {/* Subtle ambient album bleed behind mini player */}
        <div
          className="absolute inset-0 bg-cover bg-center opacity-20 pointer-events-none"
          style={{ backgroundImage: `url(${currentTrack.cover_url})`, filter: 'blur(24px) saturate(1.8)' }}
        />

        {/* Tap zone (album art + title) → opens Now Playing */}
        <div className="relative z-10 flex items-center gap-3 px-3 pt-2.5 pb-1.5" onClick={openNowPlaying}>
          <div className="relative w-10 h-10 rounded-xl overflow-hidden flex-shrink-0 shadow-md border border-white/15">
            <img src={currentTrack.cover_url} alt={currentTrack.title} className="w-full h-full object-cover" />
            {isPlaying && (
              <div className="absolute inset-0 bg-black/35 flex items-end justify-center gap-[2px] pb-1.5 px-2">
                <span className="w-[3px] bg-[#C8F560] rounded-full eq-bar-1" />
                <span className="w-[3px] bg-[#C8F560] rounded-full eq-bar-2" />
                <span className="w-[3px] bg-[#C8F560] rounded-full eq-bar-3" />
              </div>
            )}
          </div>

          <div className="flex flex-col min-w-0 flex-1">
            <span className="text-white font-bold text-sm leading-tight truncate">{currentTrack.title}</span>
            <span className="text-white/50 text-[11px] truncate">{currentTrack.artist}</span>
          </div>

          {/* Quick controls — these don't propagate to open modal */}
          <div className="flex items-center gap-1 flex-shrink-0" onClick={e => e.stopPropagation()}>
            <button onClick={prev} className="p-1 text-white/65 active:text-white transition-colors">
              <span className="material-symbols-outlined text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>skip_previous</span>
            </button>

            <button
              onClick={toggle}
              className="w-8 h-8 rounded-full flex items-center justify-center shadow-md active:scale-90 transition-transform mx-0.5 bg-[#C8F560]"
            >
              {isLoading && !isPlaying ? (
                <div className="w-4 h-4 border-2 border-black/80 border-t-transparent rounded-full animate-spin" />
              ) : (
                <span className="material-symbols-outlined text-black text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>
                  {isPlaying ? 'pause' : 'play_arrow'}
                </span>
              )}
            </button>

            <button onClick={() => next(true)} className="p-1 text-white/65 active:text-white transition-colors">
              <span className="material-symbols-outlined text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>skip_next</span>
            </button>
          </div>
        </div>

        {/* Progress bar */}
        <div className="relative z-10 w-full h-2.5 flex items-center cursor-pointer" onClick={e => e.stopPropagation()}>
          <div className="absolute left-0 right-0 h-[2px] bg-white/10 pointer-events-none" />
          <div className="absolute left-0 h-[2px] bg-[#C8F560] pointer-events-none" style={{ width: `${pct}%` }} />
          <input
            type="range"
            min="0"
            max={duration || 100}
            value={progress || 0}
            onChange={(e) => seek(Number(e.target.value))}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer m-0 z-10 touch-none"
          />
        </div>
      </div>
    </>
  );
}
