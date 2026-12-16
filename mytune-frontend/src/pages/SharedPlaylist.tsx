import { useState, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { usePlayer } from '../context/PlayerContext';
import { decodeSharedPlaylist } from '../lib/shareUtils';

export default function SharedPlaylist() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { currentTrack, playQueue } = usePlayer();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const payload = useMemo(() => {
    const d = searchParams.get('d');
    if (!d) return null;
    return decodeSharedPlaylist(d);
  }, [searchParams]);

  if (!payload) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center gap-4">
        <span className="material-symbols-outlined text-5xl text-white/25">link_off</span>
        <h2 className="text-xl font-black text-white">Invalid or Expired Share Link</h2>
        <p className="text-sm text-white/50 max-w-xs">Ask your friend to click Share on their playlist again.</p>
        <button
          onClick={() => navigate('/library')}
          className="px-6 py-2.5 rounded-full bg-[#D2EA7C] text-black font-bold text-sm"
        >
          Go to Library
        </button>
      </div>
    );
  }

  const handleSaveToLibrary = async () => {
    if (saving || saved) return;
    setSaving(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Please sign in first');

      const { data: newPlaylist, error: plError } = await supabase
        .from('playlists')
        .insert({
          user_id: user.id,
          name: payload.name,
          cover: payload.cover || 'og',
        })
        .select()
        .single();

      if (plError || !newPlaylist) throw plError || new Error('Could not create playlist');

      if (payload.tracks.length > 0) {
        const rows = payload.tracks.map(t => ({
          playlist_id: newPlaylist.id,
          user_id: user.id,
          track_id: t.id,
          title: t.title,
          artist: t.artist,
          cover_url: t.cover_url,
          preview_url: t.preview_url || '',
        }));
        const { error: tracksErr } = await supabase.from('playlist_tracks').insert(rows);
        if (tracksErr) throw tracksErr;
      }

      setSaved(true);
      toast.success(`Saved "${payload.name}" to your Library! 💜`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save playlist');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="inner-scroll h-full overflow-y-auto w-full max-w-2xl mx-auto flex flex-col" style={{ paddingBottom: '130px' }}>
      <div
        className="relative w-full flex flex-col items-center justify-end pt-10 pb-8 px-5 gap-3"
        style={{ background: 'linear-gradient(135deg, #D2EA7C 0%, #3d6b1b 100%)', minHeight: '220px' }}
      >
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />
        <div className="relative z-10 w-full flex flex-col gap-3">
          <span className="self-start text-[10px] font-extrabold uppercase tracking-widest px-3 py-1 rounded-full bg-black/40 text-[#D2EA7C] border border-[#D2EA7C]/30">
            Shared by @{payload.sharedBy}
          </span>
          <div className="flex items-end justify-between gap-3">
            <div>
              <h1 className="text-3xl font-black text-white leading-tight">{payload.name}</h1>
              <p className="text-white/65 text-sm mt-1">{payload.tracks.length} tracks</p>
            </div>
            {payload.tracks.length > 0 && (
              <button
                onClick={() => playQueue(payload.tracks, 0)}
                className="w-12 h-12 rounded-full bg-[#D2EA7C] text-black flex items-center justify-center shadow-xl active:scale-90 transition-transform flex-shrink-0"
              >
                <span className="material-symbols-outlined text-3xl" style={{ fontVariationSettings: "'FILL' 1" }}>play_arrow</span>
              </button>
            )}
          </div>

          <div className="flex gap-2.5 pt-2">
            <button
              onClick={handleSaveToLibrary}
              disabled={saving || saved}
              className="flex-1 py-2.5 rounded-full bg-[#D2EA7C] text-black font-extrabold text-sm flex items-center justify-center gap-1.5 disabled:opacity-70 active:scale-95 transition-transform"
            >
              <span className="material-symbols-outlined text-lg">{saved ? 'check_circle' : 'library_add'}</span>
              {saved ? 'Saved to Library' : saving ? 'Saving...' : 'Save to My Library'}
            </button>
            <button
              onClick={() => navigate('/library')}
              className="px-5 py-2.5 rounded-full bg-white/15 text-white font-bold text-sm"
            >
              My Library
            </button>
          </div>
        </div>
      </div>

      <div className="px-4 pt-4 flex flex-col gap-1">
        {payload.tracks.map((track, i) => {
          const isActive = currentTrack?.id === track.id;
          return (
            <div
              key={`${track.id}-${i}`}
              onClick={() => playQueue(payload.tracks, i)}
              className={`flex items-center gap-3 p-2.5 rounded-xl cursor-pointer transition-colors ${isActive ? 'bg-[#D2EA7C]/15' : 'hover:bg-white/5'}`}
            >
              <span className="text-white/30 text-xs w-5 text-center font-mono">{i + 1}</span>
              <img src={track.cover_url} className="w-11 h-11 rounded-lg object-cover flex-shrink-0" alt="" />
              <div className="flex-1 min-w-0">
                <p className={`text-sm font-bold truncate ${isActive ? 'text-[#D2EA7C]' : 'text-white'}`}>{track.title}</p>
                <p className="text-xs text-white/50 truncate">{track.artist}</p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
