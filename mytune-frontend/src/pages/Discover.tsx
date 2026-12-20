import { useState, useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { usePlayer, Track } from '../context/PlayerContext';
import { downloadAndCacheTrack, prefetchTrackSource } from '../lib/offlineCache';
import { fetchDiscoverTracks, searchAudiusTracks } from '../lib/musicApi';

function formatDur(sec?: number) {
  if (!sec || !Number.isFinite(sec)) return null;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export default function Discover() {
  const { queue, currentTrack, loadQueue, playQueue, next, toggle, isPlaying, isLoading, insertNext } = usePlayer();
  const [loading, setLoading] = useState(true);
  const [likedTracks, setLikedTracks] = useState<Set<string>>(new Set());
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const queueRef = useRef<Track[]>(queue);
  const currentTrackRef = useRef<Track | null>(currentTrack);
  const isProgrammaticScrollRef = useRef(false);
  const scrollInitiatedTrackIdRef = useRef<string | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelLockedRef = useRef(false);
  const wheelAccumRef = useRef(0);
  const wheelCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { queueRef.current = queue; }, [queue]);
  useEffect(() => { currentTrackRef.current = currentTrack; }, [currentTrack]);

  // Fetch initial full-length tracks & already-liked track IDs on mount
  useEffect(() => {
    const init = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const { data: existingLikes } = await supabase
            .from('library')
            .select('track_id')
            .eq('user_id', user.id);
          if (existingLikes) {
            setLikedTracks(new Set(existingLikes.map((r: any) => String(r.track_id))));
          }
        }
        if (queueRef.current.length === 0) {
          const singer = user?.user_metadata?.favorite_singer || 'pop';
          const tracks = await fetchDiscoverTracks(singer);
          if (tracks.length > 0) {
            loadQueue(tracks);
            tracks.slice(0, 4).forEach((t) => prefetchTrackSource(t));
          }
        }
      } catch (err) {
        console.error('Discover init error', err);
      } finally {
        setLoading(false);
      }
    };

    init();
  }, []);

  const fetchMoreArtistTracks = async (artist: string) => {
    try {
      const more = await searchAudiusTracks(artist, 10);
      if (more.length > 0) {
        insertNext(more);
      }
    } catch (err) {
      console.error('Failed to fetch related tracks', err);
    }
  };

  // Sync scroll position when currentTrack changes from external controls (Next/Prev/MiniPlayer)
  useEffect(() => {
    if (!currentTrack || !scrollContainerRef.current) return;
    if (scrollInitiatedTrackIdRef.current === currentTrack.id) {
      scrollInitiatedTrackIdRef.current = null;
      return;
    }
    const index = queueRef.current.findIndex(t => t.id === currentTrack.id);
    if (index !== -1) {
      const container = scrollContainerRef.current;
      const targetTop = index * container.clientHeight;
      if (Math.abs(container.scrollTop - targetTop) > 16) {
        isProgrammaticScrollRef.current = true;
        if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
        container.scrollTo({ top: targetTop, behavior: 'smooth' });
        scrollTimerRef.current = setTimeout(() => {
          isProgrammaticScrollRef.current = false;
        }, 550);
      }
    }
  }, [currentTrack?.id]);

  // Strict 1-song-per-swipe scrolling: debounce scroll settle + lock wheel inertia to ±1 step
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || queue.length === 0) return;

    const commitSettledIndex = (idx: number) => {
      const safeIdx = Math.max(0, Math.min(idx, queueRef.current.length - 1));
      const track = queueRef.current[safeIdx];
      if (!track || currentTrackRef.current?.id === track.id) return;
      scrollInitiatedTrackIdRef.current = track.id;
      playQueue(queueRef.current, safeIdx);
    };

    const handleSettled = () => {
      if (isProgrammaticScrollRef.current) return;
      const h = container.clientHeight;
      if (h <= 0) return;
      const idx = Math.round(container.scrollTop / h);
      commitSettledIndex(idx);
    };

    const handleScroll = () => {
      if (isProgrammaticScrollRef.current) return;
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      settleTimerRef.current = setTimeout(handleSettled, 130);
    };

    const handleWheel = (e: WheelEvent) => {
      if (queueRef.current.length <= 1) return;
      e.preventDefault();
      if (wheelLockedRef.current) return;

      wheelAccumRef.current += e.deltaY;
      if (Math.abs(wheelAccumRef.current) < 24) return;

      const direction = wheelAccumRef.current > 0 ? 1 : -1;
      wheelAccumRef.current = 0;
      wheelLockedRef.current = true;

      const h = container.clientHeight;
      const currentIdx = h > 0 ? Math.round(container.scrollTop / h) : 0;
      const nextIdx = Math.max(0, Math.min(currentIdx + direction, queueRef.current.length - 1));

      if (nextIdx !== currentIdx) {
        isProgrammaticScrollRef.current = true;
        if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
        container.scrollTo({ top: nextIdx * h, behavior: 'smooth' });
        commitSettledIndex(nextIdx);
        scrollTimerRef.current = setTimeout(() => {
          isProgrammaticScrollRef.current = false;
        }, 520);
      }

      if (wheelCooldownTimerRef.current) clearTimeout(wheelCooldownTimerRef.current);
      wheelCooldownTimerRef.current = setTimeout(() => {
        wheelLockedRef.current = false;
      }, 520);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    container.addEventListener('scrollend', handleSettled as EventListener);
    container.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      container.removeEventListener('scroll', handleScroll);
      container.removeEventListener('scrollend', handleSettled as EventListener);
      container.removeEventListener('wheel', handleWheel);
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      if (wheelCooldownTimerRef.current) clearTimeout(wheelCooldownTimerRef.current);
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    };
  }, [queue.length, playQueue]);

  const handleLike = async (track: Track) => {
    if (likedTracks.has(track.id)) {
      toast('Already in Liked Songs');
      return;
    }
    setLikedTracks(prev => new Set(prev).add(track.id));

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    try {
      const { error } = await supabase.from('library').insert({
        user_id: user.id,
        track_id: track.id,
        title: track.title,
        artist: track.artist,
        cover_url: track.cover_url,
        preview_url: track.preview_url,
      });
      if (error) throw error;
      toast.success('Added to Liked Songs');
      fetchMoreArtistTracks(track.artist);
    } catch (e: any) {
      setLikedTracks(prev => {
        const nextSet = new Set(prev);
        nextSet.delete(track.id);
        return nextSet;
      });
      console.error('Failed to save track', e);
      toast.error(e?.message || 'Failed to save track');
    }
  };

  const handleShare = async (track: Track) => {
    const shareText = `Listen to ${track.title} by ${track.artist} on MyTune`;
    try {
      if (navigator.share) {
        await navigator.share({ title: track.title, text: shareText });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(shareText);
        toast.success('Track info copied to clipboard!');
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        toast.error('Could not share track');
      }
    }
  };

  if (loading) {
    return (
      <div className="w-full h-full flex items-center justify-center" style={{ background: '#0a0a0f' }}>
        <div className="w-10 h-10 border-4 border-[#D2EA7C] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (queue.length === 0) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-4 text-white/50 p-8 text-center" style={{ background: '#0a0a0f' }}>
        <span className="material-symbols-outlined text-5xl text-[#D2EA7C]">music_off</span>
        <p>No tracks found. Try searching for something!</p>
      </div>
    );
  }

  return (
    <div
      ref={scrollContainerRef}
      className="relative w-full h-full bg-black overflow-y-scroll snap-y snap-mandatory no-scrollbar"
      style={{ touchAction: 'pan-y', overscrollBehaviorY: 'contain' }}
    >
      {queue.map((track) => {
        const isLiked = likedTracks.has(track.id);
        const isCurrent = currentTrack?.id === track.id;

        return (
          <div
            key={track.id}
            data-track-id={track.id}
            className="relative w-full h-full snap-start snap-always flex-shrink-0 overflow-hidden"
            style={{ scrollSnapAlign: 'start', scrollSnapStop: 'always' }}
          >
            {/* Full-bleed ambient background */}
            <div
              className="absolute inset-0 bg-cover bg-center scale-110"
              style={{
                backgroundImage: `url(${track.cover_url})`,
                filter: 'blur(28px) brightness(0.25) saturate(1.5)',
              }}
            />
            {/* Vignette */}
            <div className="absolute inset-0 bg-gradient-to-b from-black/50 via-transparent to-black/95 pointer-events-none" />

            {/* Album art — centered upper half with ambient playing aura */}
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none" style={{ paddingBottom: '45%' }}>
              <div className="relative">
                {isCurrent && isPlaying && (
                  <div className="absolute -inset-3 rounded-3xl bg-[#C8F560]/20 blur-2xl animate-pulse" />
                )}
                <img
                  src={track.cover_url}
                  className="relative w-52 h-52 sm:w-64 sm:h-64 rounded-3xl shadow-2xl object-cover border border-white/15"
                  alt={track.title}
                  draggable={false}
                />
              </div>
            </div>

            {/* Bottom info row */}
            <div className="absolute bottom-0 left-0 right-0 px-4 pb-[155px] md:pb-[102px] flex flex-row items-end justify-between gap-2 pointer-events-none">

              {/* Left: Track info + controls */}
              <div className="flex-1 min-w-0 flex flex-col gap-2 pointer-events-auto">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full uppercase tracking-wider bg-[#D2EA7C]/20 text-[#D2EA7C] border border-[#D2EA7C]/30">
                    {`FULL${formatDur(track.duration) && (track.source === 'youtube' || track.source === 'audius' || track.source === 'custom') ? ` • ${formatDur(track.duration)}` : ''}`}
                  </span>
                </div>
                <h2 className="text-xl sm:text-2xl font-black text-white leading-tight" style={{ textShadow: '0 2px 8px rgba(0,0,0,0.8)' }}>
                  {track.title}
                </h2>
                <p className="text-sm text-white/70 font-semibold truncate">
                  @{track.artist.toLowerCase().replace(/\s+/g, '')}
                </p>

                {/* Play/Pause + Skip + Lyrics — only on current card */}
                {isCurrent && (
                  <div className="flex items-center gap-2.5 mt-1">
                    <button
                      onClick={() => toggle()}
                      className="w-12 h-12 rounded-full flex items-center justify-center active:scale-90 transition-transform bg-[#C8F560]"
                      style={{ boxShadow: '0 4px 22px rgba(200,245,96,0.4)' }}
                    >
                      {isLoading && !isPlaying ? (
                        <div className="w-5 h-5 border-[2.5px] border-black/80 border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <span className="material-symbols-outlined text-black text-2xl" style={{ fontVariationSettings: "'FILL' 1" }}>
                          {isPlaying ? 'pause' : 'play_arrow'}
                        </span>
                      )}
                    </button>
                    <button
                      onClick={() => next(true)}
                      className="w-10 h-10 rounded-full flex items-center justify-center active:scale-90 transition-transform glass"
                    >
                      <span className="material-symbols-outlined text-white text-xl" style={{ fontVariationSettings: "'FILL' 1" }}>skip_next</span>
                    </button>
                    <button
                      onClick={() => window.dispatchEvent(new CustomEvent('mytune:open-now-playing'))}
                      className="px-3.5 h-10 rounded-full flex items-center gap-1.5 active:scale-95 transition-transform glass text-xs font-bold text-white/90"
                    >
                      <span className="material-symbols-outlined text-[#C8F560] text-base">lyrics</span>
                      Lyrics
                    </button>
                  </div>
                )}

                {/* Tap to play — when not current */}
                {!isCurrent && (
                  <button
                    onClick={() => {
                      const idx = queue.findIndex(t => t.id === track.id);
                      playQueue(queue, idx);
                    }}
                    className="self-start mt-1 flex items-center gap-2 px-4 py-2 rounded-full text-black text-sm font-bold active:scale-95 transition-transform"
                    style={{ background: '#D2EA7C', boxShadow: '0 2px 12px rgba(245,230,66,0.3)' }}
                  >
                    <span className="material-symbols-outlined text-black text-base" style={{ fontVariationSettings: "'FILL' 1" }}>play_arrow</span>
                    Play
                  </button>
                )}
              </div>

              {/* Right: Vertical action column */}
              <div className="flex flex-col items-center gap-4 pb-1 flex-shrink-0 pointer-events-auto">
                {/* Like */}
                <div className="flex flex-col items-center gap-0.5">
                  <button
                    onClick={() => handleLike(track)}
                    className="w-11 h-11 rounded-full flex items-center justify-center transition-all active:scale-90 shadow-lg"
                    style={{
                      background: isLiked ? '#D2EA7C' : 'rgba(255,255,255,0.1)',
                      backdropFilter: 'blur(12px)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      boxShadow: isLiked ? '0 0 16px rgba(245,230,66,0.4)' : 'none',
                    }}
                  >
                    <span
                      className="material-symbols-outlined text-[22px]"
                      style={{ fontVariationSettings: isLiked ? "'FILL' 1" : "'FILL' 0", color: isLiked ? '#0a0a0f' : 'white' }}
                    >
                      favorite
                    </span>
                  </button>
                  <span className="text-white/70 text-[10px] font-bold">{isLiked ? 'Liked' : 'Like'}</span>
                </div>

                {/* Add to playlist */}
                <div className="flex flex-col items-center gap-0.5">
                  <button
                    onClick={() => window.dispatchEvent(new CustomEvent('mytune:add-to-playlist', { detail: track }))}
                    className="w-11 h-11 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                    style={{ background: 'rgba(255,255,255,0.1)', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.12)' }}
                  >
                    <span className="material-symbols-outlined text-white text-[22px]" style={{ fontVariationSettings: "'FILL' 1" }}>playlist_add</span>
                  </button>
                  <span className="text-white/70 text-[10px] font-bold">Save</span>
                </div>

                {/* Download */}
                <div className="flex flex-col items-center gap-0.5">
                  <button
                    onClick={async () => {
                      try {
                        const result = await downloadAndCacheTrack(track);
                        toast.success(result === 'downloaded' ? 'Saved offline & downloaded ✓' : 'Opened audio stream');
                      } catch {
                        toast.error('Download failed');
                      }
                    }}
                    className="w-11 h-11 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                    style={{ background: 'rgba(255,255,255,0.1)', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.12)' }}
                  >
                    <span className="material-symbols-outlined text-white text-[22px]" style={{ fontVariationSettings: "'FILL' 1" }}>download</span>
                  </button>
                  <span className="text-white/70 text-[10px] font-bold">Download</span>
                </div>

                {/* Share */}
                <div className="flex flex-col items-center gap-0.5">
                  <button
                    onClick={() => handleShare(track)}
                    className="w-11 h-11 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                    style={{ background: 'rgba(255,255,255,0.1)', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.12)' }}
                  >
                    <span className="material-symbols-outlined text-white text-[22px]" style={{ fontVariationSettings: "'FILL' 1" }}>share</span>
                  </button>
                  <span className="text-white/70 text-[10px] font-bold">Share</span>
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
