import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { usePlayer, Track } from '../context/PlayerContext';
import AddToPlaylistModal from '../components/AddToPlaylistModal';

const GENRES = ['Pop', 'Hip Hop', 'Rock', 'Electronic', 'R&B', 'Alternative'];

function mapITunesResults(results: any[]): Track[] {
  const seen = new Set<string>();
  const mapped: Track[] = [];
  for (const t of results || []) {
    const id = String(t.trackId);
    const cover_url = t.artworkUrl100 ? t.artworkUrl100.replace('100x100bb', '600x600bb') : '';
    const preview_url = t.previewUrl || '';
    if (id && cover_url && preview_url && !seen.has(id)) {
      seen.add(id);
      mapped.push({
        id,
        title: t.trackName,
        artist: t.artistName,
        cover_url,
        preview_url,
      });
    }
  }
  return mapped;
}

export default function Search() {
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [genreTracks, setGenreTracks] = useState<Record<string, Track[]>>({});
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());

  const { currentTrack, isPlaying: playerIsPlaying, playQueue } = usePlayer();

  const [modalOpen, setModalOpen] = useState(false);
  const [selectedTrack, setSelectedTrack] = useState<Track | null>(null);

  // Load liked tracks & initial genres from iTunes API
  useEffect(() => {
    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!user) return;
      const { data } = await supabase.from('library').select('track_id').eq('user_id', user.id);
      if (data) setLikedIds(new Set(data.map((r: any) => String(r.track_id))));
    });

    GENRES.forEach(async (genre) => {
      try {
        const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(genre)}&limit=15&media=music`);
        const data = await res.json();
        setGenreTracks(prev => ({ ...prev, [genre]: mapITunesResults(data?.results) }));
      } catch (e) {
        console.error(`Error fetching genre ${genre}`, e);
      }
    });
  }, []);

  // Handle Search
  useEffect(() => {
    if (!query.trim()) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(async () => {
      setIsSearching(true);
      try {
        const res = await fetch(
          `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&limit=25&media=music`,
          { signal: controller.signal }
        );
        const data = await res.json();
        setSearchResults(mapITunesResults(data?.results));
      } catch (e: any) {
        if (e?.name !== 'AbortError') {
          console.error('Search failed', e);
        }
      } finally {
        setIsSearching(false);
      }
    }, 450);

    return () => {
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [query]);

  const saveToLibrary = async (track: Track, e: React.MouseEvent) => {
    e.stopPropagation();
    if (likedIds.has(track.id)) {
      toast('Already in Liked Songs');
      return;
    }
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;

    setLikedIds(prev => new Set(prev).add(track.id));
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
      toast.success('Saved to Liked Songs ✓');
    } catch (err: any) {
      setLikedIds(prev => {
        const next = new Set(prev);
        next.delete(track.id);
        return next;
      });
      console.error('Failed to save track', err);
      toast.error(err?.message || 'Failed to save track');
    }
  };

  const openPlaylistModal = (track: Track, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedTrack(track);
    setModalOpen(true);
  };

  const handlePlay = (track: Track, list: Track[]) => {
    const startIndex = list.findIndex(t => t.id === track.id);
    playQueue(list, startIndex >= 0 ? startIndex : 0);
  };

  const renderTrackCard = (track: Track, list: Track[]) => {
    const isCurrent = currentTrack?.id === track.id;
    const isLiked = likedIds.has(track.id);
    return (
      <div key={track.id} className="flex-shrink-0 w-32 group relative rounded-xl overflow-hidden cursor-pointer" onClick={() => handlePlay(track, list)}>
        <div className="relative w-32 h-32 mb-2 rounded-xl overflow-hidden shadow-lg">
          <img src={track.cover_url} alt={track.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />

          {/* Play Overlay */}
          <div className={`absolute inset-0 bg-black/45 flex items-center justify-center transition-opacity ${isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
            {isCurrent && playerIsPlaying ? (
              <div className="w-6 h-6 flex justify-between items-end">
                <div className="w-1.5 bg-[#D2EA7C] h-full animate-bounce" style={{ animationDelay: '0ms' }} />
                <div className="w-1.5 bg-[#D2EA7C] h-2/3 animate-bounce" style={{ animationDelay: '150ms' }} />
                <div className="w-1.5 bg-[#D2EA7C] h-full animate-bounce" style={{ animationDelay: '300ms' }} />
              </div>
            ) : (
              <div className="w-10 h-10 rounded-full flex items-center justify-center shadow-xl bg-[#D2EA7C]">
                <span className="material-symbols-outlined text-black text-lg" style={{ fontVariationSettings: "'FILL' 1" }}>
                  play_arrow
                </span>
              </div>
            )}
          </div>

          {/* Action Buttons Overlay — visible on touch devices, hover-revealed on desktop */}
          <div className="absolute top-1.5 right-1.5 flex flex-col gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
            <button
              onClick={(e) => saveToLibrary(track, e)}
              className={`w-7 h-7 rounded-full backdrop-blur-md flex items-center justify-center transition-colors ${isLiked ? 'bg-[#D2EA7C] text-black' : 'bg-black/60 text-white hover:text-[#D2EA7C]'}`}
              title="Like"
            >
              <span className="material-symbols-outlined text-[15px]" style={{ fontVariationSettings: isLiked ? "'FILL' 1" : "'FILL' 0" }}>favorite</span>
            </button>
            <button
              onClick={(e) => openPlaylistModal(track, e)}
              className="w-7 h-7 rounded-full bg-black/60 backdrop-blur-md flex items-center justify-center hover:bg-black/80 hover:text-[#D2EA7C] text-white"
              title="Add to playlist"
            >
              <span className="material-symbols-outlined text-[15px]">playlist_add</span>
            </button>
          </div>
        </div>
        <p className={`text-sm font-bold truncate ${isCurrent ? 'text-[#D2EA7C]' : 'text-white'}`}>{track.title}</p>
        <p className="text-xs text-white/50 truncate mt-0.5">{track.artist}</p>
      </div>
    );
  };

  return (
    <div className="inner-scroll h-full overflow-y-auto px-4 pt-4 pb-6 w-full max-w-4xl mx-auto flex flex-col gap-6" style={{ paddingBottom: '110px' }}>

      {/* Search Bar */}
      <div className="sticky top-0 pt-2 pb-2 bg-transparent z-40">
        <div className="relative w-full">
          <span className="material-symbols-outlined absolute left-4 top-1/2 -translate-y-1/2 text-white/50 text-xl" style={{ fontVariationSettings: "'FILL' 0" }}>
            search
          </span>
          <input
            className="w-full bg-[#110f14] border border-white/10 rounded-full py-3.5 pl-12 pr-11 text-base text-white placeholder-white/35 transition-all duration-200 focus:border-[#D2EA7C] focus:outline-none focus:ring-2 focus:ring-[#D2EA7C]/25"
            placeholder="Artists, songs, or albums"
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-white/10 flex items-center justify-center text-white/60 hover:text-white"
              aria-label="Clear search"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          )}
        </div>
      </div>

      {query.trim() ? (
        /* Search Results View */
        <section>
          <h2 className="text-xl font-extrabold mb-4 text-white">Top Results</h2>
          {isSearching ? (
            <div className="flex justify-center py-10">
              <div className="w-8 h-8 border-4 border-[#D2EA7C] border-t-transparent rounded-full animate-spin"></div>
            </div>
          ) : searchResults.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {searchResults.map(track => {
                const isCurrent = currentTrack?.id === track.id;
                const isLiked = likedIds.has(track.id);
                return (
                  <div key={track.id} onClick={() => handlePlay(track, searchResults)} className={`flex items-center gap-3 p-2 rounded-xl cursor-pointer transition-colors group ${isCurrent ? 'bg-[#D2EA7C]/10' : 'hover:bg-white/5'}`}>
                    <div className="relative w-12 h-12 rounded-md overflow-hidden flex-shrink-0 shadow-md">
                      <img src={track.cover_url} className="w-full h-full object-cover" alt="" />
                      <div className={`absolute inset-0 bg-black/50 flex items-center justify-center transition-opacity ${isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                         <span className="material-symbols-outlined text-white text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>
                            {isCurrent && playerIsPlaying ? 'pause' : 'play_arrow'}
                         </span>
                      </div>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm font-bold truncate ${isCurrent ? 'text-[#D2EA7C]' : 'text-white group-hover:text-[#D2EA7C] transition-colors'}`}>{track.title}</p>
                      <p className="text-xs text-white/50 truncate">{track.artist}</p>
                    </div>
                    <div className="flex items-center opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                      <button
                        onClick={(e) => saveToLibrary(track, e)}
                        className={`p-2 transition-colors ${isLiked ? 'text-[#D2EA7C]' : 'text-white/50 hover:text-[#D2EA7C]'}`}
                      >
                        <span className="material-symbols-outlined text-[20px]" style={{ fontVariationSettings: isLiked ? "'FILL' 1" : "'FILL' 0" }}>favorite</span>
                      </button>
                      <button
                        onClick={(e) => openPlaylistModal(track, e)}
                        className="p-2 hover:text-[#D2EA7C] text-white/50"
                      >
                        <span className="material-symbols-outlined text-[20px]">playlist_add</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-white/50 text-center py-10">No results found for "{query}"</p>
          )}
        </section>
      ) : (
        /* Default Browse View */
        <div className="flex flex-col gap-8 pb-4">
          {GENRES.map(genre => {
            const tracks = genreTracks[genre];
            if (!tracks) {
              return (
                <section key={genre}>
                  <h2 className="text-xl font-extrabold mb-4 text-white">{genre}</h2>
                  <div className="flex gap-4 overflow-x-auto pb-4 no-scrollbar">
                    {[1,2,3,4].map(i => (
                      <div key={i} className="flex-shrink-0 w-32">
                         <div className="w-32 h-32 bg-white/5 rounded-xl mb-2 animate-pulse" />
                         <div className="w-24 h-4 bg-white/5 rounded mt-1 animate-pulse" />
                      </div>
                    ))}
                  </div>
                </section>
              );
            }
            if (tracks.length === 0) return null;

            return (
              <section key={genre}>
                <h2 className="text-xl font-extrabold mb-4 text-white">{genre}</h2>
                <div className="flex gap-4 overflow-x-auto pb-4 no-scrollbar">
                  {tracks.map(t => renderTrackCard(t, tracks))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <AddToPlaylistModal isOpen={modalOpen} onClose={() => setModalOpen(false)} track={selectedTrack} />
    </div>
  );
}
