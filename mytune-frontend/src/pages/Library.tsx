import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { usePlayer, Track } from '../context/PlayerContext';
import { listOfflineTracks, removeOfflineTrack } from '../lib/offlineCache';
import { buildSharedPlaylistUrl } from '../lib/shareUtils';

// ─── Preset gradient covers ────────────────────────────────────────────────
const GRADIENT_PRESETS = [
  { id: 'og',   label: 'MyTune',   css: 'linear-gradient(135deg, #D2EA7C 0%, #78A723 100%)' },
  { id: 'void', label: 'Void',     css: 'linear-gradient(135deg, #0F0C29 0%, #302B63 50%, #24243e 100%)' },
  { id: 'sun',  label: 'Sunrise',  css: 'linear-gradient(135deg, #f83600 0%, #f9d423 100%)' },
  { id: 'ocean',label: 'Ocean',    css: 'linear-gradient(135deg, #2193b0 0%, #6dd5ed 100%)' },
  { id: 'pine', label: 'Forest',   css: 'linear-gradient(135deg, #134E5E 0%, #71B280 100%)' },
  { id: 'rose', label: 'Rose',     css: 'linear-gradient(135deg, #ee0979 0%, #ff6a00 100%)' },
  { id: 'mid',  label: 'Midnight', css: 'linear-gradient(135deg, #232526 0%, #414345 100%)' },
  { id: 'neon', label: 'Neon',     css: 'linear-gradient(135deg, #12c2e9 0%, #c471ed 50%, #f64f59 100%)' },
  { id: 'gold', label: 'Gold',     css: 'linear-gradient(135deg, #c6a700 0%, #ffe259 100%)' },
  { id: 'deep', label: 'Deep',     css: 'linear-gradient(135deg, #360033 0%, #0b8793 100%)' },
];

// ─── Emoji shortcuts ────────────────────────────────────────────────────────
const EMOJI_COVERS = ['🎵', '🔥', '💜', '🌙', '🎧', '⚡', '🌊', '🌿', '🎤', '🏋️'];

// ─── Playlist Cover component (renders consistently everywhere) ─────────────
function PlaylistCover({
  cover,
  size = 'md',
  className = '',
}: {
  cover?: string | null;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const s = size === 'sm' ? 'w-12 h-12' : size === 'lg' ? 'w-full aspect-square' : 'w-36 h-36';
  const textSize = size === 'sm' ? 'text-2xl' : size === 'lg' ? 'text-7xl' : 'text-4xl';

  if (!cover) {
    return (
      <div className={`${s} ${className} rounded-xl flex items-center justify-center bg-[#25212c] border border-white/5`}>
        <span className="material-symbols-outlined text-white/20 text-4xl">queue_music</span>
      </div>
    );
  }

  // Is it an emoji?
  if (cover.length <= 4 && /\p{Emoji}/u.test(cover)) {
    return (
      <div className={`${s} ${className} rounded-xl flex items-center justify-center bg-[#1e1b24]`}>
        <span className={textSize}>{cover}</span>
      </div>
    );
  }

  // Is it a data URL / blob URL / https image?
  if (cover.startsWith('data:') || cover.startsWith('blob:') || cover.startsWith('http')) {
    return (
      <img src={cover} alt="" className={`${s} ${className} rounded-xl object-cover`} />
    );
  }

  // Otherwise it's a gradient preset ID
  const preset = GRADIENT_PRESETS.find(p => p.id === cover);
  return (
    <div
      className={`${s} ${className} rounded-xl`}
      style={{ background: preset?.css || GRADIENT_PRESETS[0].css }}
    />
  );
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function fileToCompressedDataUrl(file: File, maxSize = 400): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas not supported'));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load image'));
    };
    img.src = objectUrl;
  });
}

// ─── Playlist Cover Picker modal ─────────────────────────────────────────────
function CoverPickerModal({
  current,
  onSave,
  onClose,
}: {
  current?: string | null;
  onSave: (cover: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'gradient' | 'emoji' | 'photo'>('gradient');
  const [selected, setSelected] = useState<string>(current || GRADIENT_PRESETS[0].id);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const ext = file.name.split('.').pop() || 'jpg';
      const fileName = `playlist-covers/${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from('covers').upload(fileName, file, { contentType: file.type, upsert: true });
      if (error) {
        console.warn('Storage upload failed, using compressed data URL:', error.message);
        const dataUrl = await fileToCompressedDataUrl(file);
        setSelected(dataUrl);
        setTab('photo');
        return;
      }
      const { data } = supabase.storage.from('covers').getPublicUrl(fileName);
      setSelected(data.publicUrl);
      setTab('photo');
    } catch (err: any) {
      console.error(err);
      try {
        const dataUrl = await fileToCompressedDataUrl(file);
        setSelected(dataUrl);
        setTab('photo');
      } catch {
        toast.error('Failed to process image');
      }
    } finally {
      setUploading(false);
    }
  };

  const TABS = [
    { id: 'gradient', label: 'Color', icon: 'palette' },
    { id: 'emoji',    label: 'Emoji', icon: 'mood' },
    { id: 'photo',    label: 'Photo', icon: 'image' },
  ] as const;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-end justify-center"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-lg bg-[#111] border-t border-white/10 rounded-t-3xl p-6 flex flex-col gap-5 z-10"
        onClick={e => e.stopPropagation()}
      >
        {/* Handle */}
        <div className="w-10 h-1 bg-white/20 rounded-full mx-auto -mt-1 mb-1" />

        <h3 className="text-lg font-black text-white">Playlist Cover</h3>

        {/* Live Preview */}
        <div className="flex items-center gap-4">
          <PlaylistCover cover={selected} size="md" className="shadow-xl flex-shrink-0" />
          <div className="text-white/50 text-sm leading-relaxed">
            Pick a <strong className="text-white">color</strong>, an <strong className="text-white">emoji</strong>, or upload a <strong className="text-white">photo</strong> as your playlist cover.
          </div>
        </div>

        {/* Tab switcher */}
        <div className="flex gap-1 bg-white/5 rounded-full p-1">
          {TABS.map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-full text-sm font-bold transition-all ${
                tab === t.id ? 'bg-[#D2EA7C] text-black shadow' : 'text-white/50 hover:text-white'
              }`}
            >
              <span className="material-symbols-outlined text-base" style={{ fontVariationSettings: "'FILL' 1" }}>{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>

        {/* Gradient grid */}
        {tab === 'gradient' && (
          <div className="grid grid-cols-5 gap-3">
            {GRADIENT_PRESETS.map(preset => (
              <button
                key={preset.id}
                onClick={() => setSelected(preset.id)}
                className={`w-full aspect-square rounded-xl transition-all active:scale-95 ${
                  selected === preset.id ? 'ring-2 ring-[#D2EA7C] ring-offset-2 ring-offset-[#111] scale-95' : ''
                }`}
                style={{ background: preset.css }}
                title={preset.label}
              />
            ))}
          </div>
        )}

        {/* Emoji grid */}
        {tab === 'emoji' && (
          <div className="grid grid-cols-5 gap-3">
            {EMOJI_COVERS.map(em => (
              <button
                key={em}
                onClick={() => setSelected(em)}
                className={`w-full aspect-square text-3xl rounded-xl bg-[#1e1b24] flex items-center justify-center transition-all active:scale-95 ${
                  selected === em ? 'ring-2 ring-[#D2EA7C] ring-offset-2 ring-offset-[#111] scale-95' : 'hover:bg-white/10'
                }`}
              >
                {em}
              </button>
            ))}
          </div>
        )}

        {/* Photo upload */}
        {tab === 'photo' && (
          <div className="flex flex-col items-center gap-4">
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} />
            <button
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              className="w-full py-4 rounded-2xl border-2 border-dashed border-white/20 text-white/60 font-semibold hover:border-[#D2EA7C]/60 hover:text-[#D2EA7C] transition-all flex flex-col items-center gap-2 active:scale-95"
            >
              {uploading ? (
                <div className="w-7 h-7 border-2 border-[#D2EA7C] border-t-transparent rounded-full animate-spin" />
              ) : (
                <span className="material-symbols-outlined text-4xl" style={{ fontVariationSettings: "'FILL' 0" }}>add_photo_alternate</span>
              )}
              <span>{uploading ? 'Uploading...' : 'Choose from Camera Roll'}</span>
            </button>
            {selected?.startsWith('http') || selected?.startsWith('blob') || selected?.startsWith('data:') ? (
              <p className="text-xs text-white/40 text-center">Photo uploaded ✓ — tap Save to apply.</p>
            ) : null}
          </div>
        )}

        {/* Save / Cancel */}
        <div className="flex gap-3 pt-1">
          <button onClick={onClose} className="flex-1 py-3 rounded-full bg-white/10 text-white font-bold text-sm">
            Cancel
          </button>
          <button
            onClick={() => { onSave(selected); onClose(); }}
            className="flex-1 py-3 rounded-full font-bold text-sm text-black"
            style={{ background: 'linear-gradient(135deg, #D2EA7C 0%, #78A723 100%)' }}
          >
            Save Cover
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Main Library Page ────────────────────────────────────────────────────────
export default function Library() {
  const [likedTracks, setLikedTracks] = useState<any[]>([]);
  const [offlineTracks, setOfflineTracks] = useState<Track[]>([]);
  const [instaPlaylist, setInstaPlaylist] = useState<any | null>(null);
  const [instaTracks, setInstaTracks] = useState<any[]>([]);
  const [playlists, setPlaylists] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedPlaylist, setSelectedPlaylist] = useState<any | null>(null);
  const [playlistTracks, setPlaylistTracks] = useState<any[]>([]);
  const [loadingTracks, setLoadingTracks] = useState(false);

  const [isCreating, setIsCreating] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [newPlaylistCover, setNewPlaylistCover] = useState<string>(GRADIENT_PRESETS[0].id);
  const [showCoverPicker, setShowCoverPicker] = useState(false);
  const [showEditCover, setShowEditCover] = useState(false);

  const { currentTrack, playQueue } = usePlayer();
  const navigate = useNavigate();

  useEffect(() => { fetchData(); }, []);

  const fetchData = async () => {
    setLoading(true);

    // Load from cache first for instant display
    const cachedLiked = safeParseJson<any[]>(localStorage.getItem('mytune_liked_tracks'), []);
    const cachedPlaylists = safeParseJson<any[]>(localStorage.getItem('mytune_playlists'), []);
    if (cachedLiked.length) setLikedTracks(cachedLiked);
    if (cachedPlaylists.length) setPlaylists(cachedPlaylists);

    listOfflineTracks().then(setOfflineTracks).catch(() => {});

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: likedData } = await supabase.from('library').select('*').eq('user_id', user.id).order('created_at', { ascending: false });
        if (likedData) {
          setLikedTracks(likedData);
          localStorage.setItem('mytune_liked_tracks', JSON.stringify(likedData));
        }
        const { data: playlistsData } = await supabase.from('playlists').select('*').eq('user_id', user.id).order('created_at', { ascending: false });
        if (playlistsData) {
          setPlaylists(playlistsData);
          localStorage.setItem('mytune_playlists', JSON.stringify(playlistsData));
          const instaPl = playlistsData.find((p: any) => String(p.name || '').toLowerCase() === 'insta songs') || null;
          setInstaPlaylist(instaPl);
          if (instaPl) {
            const { data: iTracks } = await supabase
              .from('playlist_tracks')
              .select('*')
              .eq('playlist_id', instaPl.id)
              .order('created_at', { ascending: false });
            if (iTracks) setInstaTracks(iTracks);
          } else {
            setInstaTracks([]);
          }
        }
      }
    } catch {
      console.log('Offline: using cached library data');
    }
    setLoading(false);
  };

  const fetchPlaylistTracks = async (id: string) => {
    setLoadingTracks(true);

    const cacheKey = `mytune_playlist_${id}`;
    const cached = safeParseJson<any[]>(localStorage.getItem(cacheKey), []);
    if (cached.length) setPlaylistTracks(cached);
    else setPlaylistTracks([]);

    try {
      const { data } = await supabase.from('playlist_tracks').select('*').eq('playlist_id', id).order('created_at', { ascending: false });
      if (data) {
        setPlaylistTracks(data);
        localStorage.setItem(cacheKey, JSON.stringify(data));
      }
    } catch {
      console.log('Offline: using cached playlist tracks');
    }
    setLoadingTracks(false);
  };

  const openPlaylist = (pl: any) => {
    setSelectedPlaylist(pl);
    fetchPlaylistTracks(pl.id);
  };

  const handlePlayQueue = (tracks: any[]) => {
    if (!tracks.length) return;
    const q: Track[] = tracks.map(t => ({
      id: t.track_id || t.id,
      title: t.title,
      artist: t.artist,
      cover_url: t.cover_url,
      preview_url: t.preview_url,
      duration: t.duration,
      source: t.source,
    }));
    playQueue(q, 0);
  };

  const handlePlayTrack = (startIndex: number) => {
    if (!playlistTracks.length) return;
    const q: Track[] = playlistTracks.map(t => ({
      id: t.track_id || t.id,
      title: t.title,
      artist: t.artist,
      cover_url: t.cover_url,
      preview_url: t.preview_url,
      duration: t.duration,
      source: t.source,
    }));
    playQueue(q, startIndex);
  };

  const createPlaylist = async () => {
    if (!newPlaylistName.trim()) return;
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    try {
      const { data, error } = await supabase
        .from('playlists')
        .insert({ user_id: user.id, name: newPlaylistName.trim(), cover: newPlaylistCover })
        .select()
        .single();
      if (error) throw error;
      if (data) {
        const updatedList = [data, ...playlists];
        setPlaylists(updatedList);
        localStorage.setItem('mytune_playlists', JSON.stringify(updatedList));
        setIsCreating(false);
        setNewPlaylistName('');
        setNewPlaylistCover(GRADIENT_PRESETS[0].id);
        toast.success('Playlist created!');
      }
    } catch (err: any) {
      toast.error('Error creating playlist: ' + (err?.message || 'Unknown error'));
    }
  };

  const updatePlaylistCover = async (cover: string) => {
    if (!selectedPlaylist || selectedPlaylist.id === 'liked') return;
    try {
      const { error } = await supabase.from('playlists').update({ cover }).eq('id', selectedPlaylist.id);
      if (error) throw error;
      const updated = { ...selectedPlaylist, cover };
      setSelectedPlaylist(updated);
      setPlaylists(prev => {
        const nextList = prev.map(p => p.id === selectedPlaylist.id ? updated : p);
        localStorage.setItem('mytune_playlists', JSON.stringify(nextList));
        return nextList;
      });
      toast.success('Cover updated!');
    } catch (err: any) {
      console.error('Failed to update cover', err);
      toast.error(err?.message || 'Failed to update cover');
    }
  };

  const shareTrackList = async (name: string, cover: string | null | undefined, rawTracks: any[]) => {
    if (!rawTracks.length) {
      toast('Add some songs first before sharing!');
      return;
    }
    const { data: { user } } = await supabase.auth.getUser();
    const sharedBy =
      user?.user_metadata?.username ||
      user?.user_metadata?.full_name ||
      user?.email?.split('@')[0] ||
      'friend';

    const tracks: Track[] = rawTracks.map(t => ({
      id: t.track_id || t.id,
      title: t.title,
      artist: t.artist,
      cover_url: t.cover_url,
      preview_url: t.preview_url || '',
      duration: t.duration,
      source: t.source,
    }));

    const url = buildSharedPlaylistUrl({
      name,
      cover,
      sharedBy,
      tracks,
    });

    try {
      if (navigator.share) {
        await navigator.share({
          title: `${name} — MyTune`,
          text: `Check out my "${name}" playlist on MyTune 🎧`,
          url,
        });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Playlist link copied! Send it to friends 💜');
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        await navigator.clipboard?.writeText(url).catch(() => {});
        toast.success('Playlist link copied!');
      }
    }
  };

  const shareSelectedPlaylist = async () => {
    if (!selectedPlaylist) return;
    await shareTrackList(selectedPlaylist.name, selectedPlaylist.cover, playlistTracks);
  };

  const deletePlaylist = async () => {
    if (!selectedPlaylist || selectedPlaylist.id === 'liked') return;
    if (!window.confirm(`Delete "${selectedPlaylist.name}"?`)) return;
    try {
      const { error } = await supabase.from('playlists').delete().eq('id', selectedPlaylist.id);
      if (error) throw error;
      setPlaylists(prev => {
        const nextList = prev.filter(p => p.id !== selectedPlaylist.id);
        localStorage.setItem('mytune_playlists', JSON.stringify(nextList));
        return nextList;
      });
      localStorage.removeItem(`mytune_playlist_${selectedPlaylist.id}`);
      setSelectedPlaylist(null);
      toast.success('Playlist deleted');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete playlist');
    }
  };

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-[#D2EA7C] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // ── Playlist Detail View ───────────────────────────────────────────────────
  if (selectedPlaylist) {
    return (
      <div className="inner-scroll h-full overflow-y-auto w-full max-w-2xl mx-auto flex flex-col" style={{ paddingBottom: '120px' }}>
        {/* Hero header with cover */}
        <div
          className="relative w-full flex flex-col items-center justify-end pt-8 pb-8 px-4 gap-4"
          style={{
            background: (() => {
              const c = selectedPlaylist.cover;
              if (!c) return 'linear-gradient(135deg, #D2EA7C 0%, #78A723 100%)';
              if (c.length <= 4) return '#1e1b24';
              if (c.startsWith('http') || c.startsWith('blob') || c.startsWith('data')) return 'transparent';
              const p = GRADIENT_PRESETS.find(x => x.id === c);
              return p?.css || GRADIENT_PRESETS[0].css;
            })(),
            minHeight: '220px',
          }}
        >
          {/* If it's a photo, show as full-bleed behind */}
          {selectedPlaylist.cover?.startsWith?.('http') || selectedPlaylist.cover?.startsWith?.('blob') || selectedPlaylist.cover?.startsWith?.('data:') ? (
            <img src={selectedPlaylist.cover} alt="" className="absolute inset-0 w-full h-full object-cover opacity-50" />
          ) : null}
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 to-transparent" />

          {/* Emoji big in center */}
          {selectedPlaylist.cover && selectedPlaylist.cover.length <= 4 ? (
            <span className="text-7xl relative z-10 mb-2">{selectedPlaylist.cover}</span>
          ) : null}

          <div className="relative z-10 w-full flex items-end justify-between gap-3">
            <div>
              <h1 className="text-3xl font-black text-white tracking-tight leading-tight">{selectedPlaylist.name}</h1>
              <p className="text-white/60 text-sm mt-1">{playlistTracks.length} tracks</p>
            </div>
            <div className="flex items-center gap-2">
              {/* Share with Friends */}
              {playlistTracks.length > 0 && selectedPlaylist.id !== 'offline' && (
                <button
                  onClick={shareSelectedPlaylist}
                  className="w-9 h-9 rounded-full bg-black/40 backdrop-blur border border-white/20 flex items-center justify-center active:scale-90 transition-transform"
                  title="Share Playlist with Friends"
                >
                  <span className="material-symbols-outlined text-[#D2EA7C] text-lg">share</span>
                </button>
              )}
              {/* Edit cover button */}
              {selectedPlaylist.id !== 'liked' && selectedPlaylist.id !== 'offline' && (
                <button
                  onClick={() => setShowEditCover(true)}
                  className="w-9 h-9 rounded-full bg-black/40 backdrop-blur border border-white/20 flex items-center justify-center active:scale-90 transition-transform"
                  title="Change Cover"
                >
                  <span className="material-symbols-outlined text-white text-lg" style={{ fontVariationSettings: "'FILL' 0" }}>edit</span>
                </button>
              )}
              {/* Delete */}
              {selectedPlaylist.id !== 'liked' && selectedPlaylist.id !== 'offline' && (
                <button onClick={deletePlaylist} className="w-9 h-9 rounded-full bg-red-500/20 text-red-400 flex items-center justify-center active:scale-90 transition-transform" title="Delete">
                  <span className="material-symbols-outlined text-lg">delete</span>
                </button>
              )}
              {/* Play all */}
              {playlistTracks.length > 0 && (
                <button
                  onClick={() => handlePlayQueue(playlistTracks)}
                  className="w-11 h-11 rounded-full text-black flex items-center justify-center shadow-lg active:scale-90 transition-transform"
                  style={{ background: 'linear-gradient(135deg, #D2EA7C 0%, #78A723 100%)' }}
                >
                  <span className="material-symbols-outlined text-2xl" style={{ fontVariationSettings: "'FILL' 1" }}>play_arrow</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Back button */}
        <div className="px-4 pt-4">
          <button onClick={() => setSelectedPlaylist(null)} className="flex items-center gap-2 text-white/60 hover:text-white transition-colors mb-2">
            <span className="material-symbols-outlined text-xl">arrow_back</span>
            <span className="text-sm font-semibold">Back to Library</span>
          </button>
        </div>

        {/* Track list */}
        <div className="px-4 flex flex-col gap-1">
          {loadingTracks ? (
            <div className="flex justify-center py-10"><div className="w-8 h-8 border-4 border-[#D2EA7C] border-t-transparent rounded-full animate-spin" /></div>
          ) : playlistTracks.length === 0 ? (
            <div className="bg-[#1e1b24] border border-white/5 rounded-2xl p-6 text-center text-white/40 mt-4">
              No tracks yet — add songs from the Discover feed!
            </div>
          ) : (
            playlistTracks.map((track, i) => {
              const isActive = currentTrack?.id === (track.track_id || track.id);
              return (
                <div
                  key={track.id}
                  onClick={() => handlePlayTrack(i)}
                  className={`flex items-center gap-3 p-2.5 rounded-xl cursor-pointer transition-colors group ${isActive ? 'bg-[#D2EA7C]/10' : 'hover:bg-white/5'}`}
                >
                  <span className="text-white/30 text-xs w-5 text-center font-mono flex-shrink-0">{i + 1}</span>
                  <div className="relative w-11 h-11 rounded-lg overflow-hidden flex-shrink-0">
                    <img src={track.cover_url} className="w-full h-full object-cover" alt="" />
                    {isActive && (
                      <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                        <span className="material-symbols-outlined text-[#D2EA7C] text-base" style={{ fontVariationSettings: "'FILL' 1" }}>graphic_eq</span>
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm font-bold truncate ${isActive ? 'text-[#D2EA7C]' : 'text-white'}`}>{track.title}</p>
                    <p className="text-xs text-white/50 truncate">{track.artist}</p>
                  </div>
                  <button
                    onClick={async e => {
                      e.stopPropagation();
                      try {
                        if (selectedPlaylist.id === 'offline') {
                          await removeOfflineTrack(track.id);
                          setOfflineTracks(prev => prev.filter(t => t.id !== track.id));
                        } else if (selectedPlaylist.id === 'liked') {
                          const { error } = await supabase.from('library').delete().eq('id', track.id);
                          if (error) throw error;
                          setLikedTracks(prev => {
                            const nextLiked = prev.filter(t => t.id !== track.id);
                            localStorage.setItem('mytune_liked_tracks', JSON.stringify(nextLiked));
                            return nextLiked;
                          });
                        } else {
                          const { error } = await supabase.from('playlist_tracks').delete().eq('id', track.id);
                          if (error) throw error;
                        }
                        setPlaylistTracks(prev => {
                          const nextTracks = prev.filter(t => t.id !== track.id);
                          if (selectedPlaylist.id !== 'liked' && selectedPlaylist.id !== 'offline') {
                            localStorage.setItem(`mytune_playlist_${selectedPlaylist.id}`, JSON.stringify(nextTracks));
                          }
                          return nextTracks;
                        });
                        toast.success(selectedPlaylist.id === 'offline' ? 'Removed from offline storage' : 'Removed from playlist');
                      } catch (err: any) {
                        toast.error(err?.message || 'Failed to remove track');
                      }
                    }}
                    className="p-1.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity text-white/40 hover:text-red-400"
                  >
                    <span className="material-symbols-outlined text-lg">delete</span>
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Edit cover picker */}
        {showEditCover && (
          <CoverPickerModal
            current={selectedPlaylist.cover}
            onSave={updatePlaylistCover}
            onClose={() => setShowEditCover(false)}
          />
        )}
      </div>
    );
  }

  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 12) return 'Good Morning';
    if (h < 17) return 'Good Afternoon';
    return 'Good Evening';
  })();

  // ── Library List View ──────────────────────────────────────────────────────
  return (
    <div className="inner-scroll h-full overflow-y-auto px-4 pt-6 w-full max-w-2xl mx-auto flex flex-col gap-6" style={{ paddingBottom: '130px' }}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-[#C8F560] uppercase tracking-widest">{greeting}</p>
          <h1 className="text-3xl font-black text-white">Your Library</h1>
        </div>
        {likedTracks.length > 0 && (
          <button
            onClick={() => {
              const shuffled = [...likedTracks].sort(() => 0.5 - Math.random());
              handlePlayQueue(shuffled);
            }}
            className="px-4 py-2 rounded-full bg-[#C8F560] text-black text-xs font-extrabold flex items-center gap-1.5 shadow-lg active:scale-95 transition-transform flex-shrink-0"
          >
            <span className="material-symbols-outlined text-base">shuffle</span>
            Shuffle Liked
          </button>
        )}
      </div>

      {/* Insta Songs & Downloader Section */}
      <section className="glass-card p-4 flex flex-col gap-3 border border-[#D2EA7C]/20">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-[#D2EA7C]/15 border border-[#D2EA7C]/30 flex items-center justify-center flex-shrink-0">
              <span className="material-symbols-outlined text-[#D2EA7C] text-2xl">downloading</span>
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-black text-white truncate">Insta Songs & Downloads</h2>
              <p className="text-xs text-white/50 truncate">
                {instaTracks.length > 0 ? `${instaTracks.length} saved Insta songs` : 'Extract Reels & local MP3s'}
              </p>
            </div>
          </div>
          <button
            onClick={() => navigate('/create')}
            className="px-3.5 py-2 rounded-full bg-[#D2EA7C] text-black text-xs font-extrabold flex items-center gap-1 flex-shrink-0 active:scale-95 transition-transform"
          >
            <span className="material-symbols-outlined text-base">add</span>
            Download
          </button>
        </div>

        <div className="flex gap-2">
          {instaPlaylist && (
            <button
              onClick={() => openPlaylist(instaPlaylist)}
              className="flex-1 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5"
            >
              <span className="material-symbols-outlined text-base">queue_music</span>
              Open Insta Songs
            </button>
          )}
          <button
            onClick={() => {
              if (instaTracks.length > 0) {
                shareTrackList('Insta Songs', 'og', instaTracks);
              } else {
                navigate('/create');
              }
            }}
            className="flex-1 py-2 rounded-xl bg-[#D2EA7C]/15 hover:bg-[#D2EA7C]/25 text-[#D2EA7C] text-xs font-bold flex items-center justify-center gap-1.5"
          >
            <span className="material-symbols-outlined text-base">share</span>
            {instaTracks.length > 0 ? 'Share Insta Library' : 'Add Insta Song'}
          </button>
        </div>
      </section>

      {/* Playlists */}
      <section className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-white">Playlists</h2>
          <div className="flex items-center gap-2">
            <button
              onClick={() => navigate('/create')}
              className="flex items-center gap-1 text-xs text-white/80 font-bold bg-white/10 px-3 py-1.5 rounded-full hover:bg-white/15 transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">upload_file</span>
              Upload / Insta
            </button>
            <button
              onClick={() => setIsCreating(!isCreating)}
              className="flex items-center gap-1 text-sm text-[#D2EA7C] font-bold bg-[#D2EA7C]/10 px-3 py-1.5 rounded-full hover:bg-[#D2EA7C]/20 transition-colors"
            >
              <span className="material-symbols-outlined text-[18px]">add</span>
              New
            </button>
          </div>
        </div>

        {/* Create playlist form */}
        {isCreating && (
          <div className="bg-[#1e1b24] border border-white/10 rounded-2xl p-4 flex flex-col gap-4">
            <div className="flex items-center gap-3">
              {/* Cover preview — tap to change */}
              <button
                onClick={() => setShowCoverPicker(true)}
                className="relative flex-shrink-0 group"
                title="Choose cover"
              >
                <PlaylistCover cover={newPlaylistCover} size="sm" />
                <div className="absolute inset-0 bg-black/50 rounded-xl opacity-0 group-hover:opacity-100 group-active:opacity-100 flex items-center justify-center transition-opacity">
                  <span className="material-symbols-outlined text-white text-base">edit</span>
                </div>
              </button>
              <input
                value={newPlaylistName}
                onChange={e => setNewPlaylistName(e.target.value)}
                placeholder="Playlist name..."
                className="flex-1 bg-transparent text-white outline-none placeholder-white/30 text-base font-semibold py-1 border-b border-white/10 focus:border-[#D2EA7C] transition-colors"
                autoFocus
                onKeyDown={e => e.key === 'Enter' && createPlaylist()}
              />
            </div>
            <p className="text-xs text-white/40 -mt-2 ml-14">Tap the icon above to pick a cover.</p>
            <div className="flex gap-2">
              <button onClick={() => { setIsCreating(false); setNewPlaylistName(''); }} className="flex-1 py-2.5 rounded-xl bg-white/10 text-white font-bold text-sm">Cancel</button>
              <button
                onClick={createPlaylist}
                disabled={!newPlaylistName.trim()}
                className="flex-1 py-2.5 rounded-xl font-bold text-sm text-black disabled:opacity-40"
                style={{ background: 'linear-gradient(135deg, #D2EA7C 0%, #78A723 100%)' }}
              >
                Create
              </button>
            </div>
          </div>
        )}

        {/* Horizontal playlist grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {/* Liked Songs */}
          <div
            onClick={() => { setSelectedPlaylist({ id: 'liked', name: 'Liked Songs', cover: null }); setPlaylistTracks(likedTracks); }}
            className="cursor-pointer group"
          >
            <div className="w-full aspect-square rounded-xl flex items-center justify-center mb-2 shadow-lg group-hover:scale-105 transition-transform border border-[#D2EA7C]/20 group-active:scale-95" style={{ background: 'linear-gradient(135deg, #D2EA7C 0%, #78A723 100%)' }}>
              <span className="material-symbols-outlined text-5xl text-white" style={{ fontVariationSettings: "'FILL' 1" }}>favorite</span>
            </div>
            <p className="text-sm font-bold text-white truncate">Liked Songs</p>
            <p className="text-xs text-[#D2EA7C]">{likedTracks.length} songs</p>
          </div>

          {/* Offline Downloads */}
          <div
            onClick={() => { setSelectedPlaylist({ id: 'offline', name: 'Offline Downloads', cover: 'ocean' }); setPlaylistTracks(offlineTracks); }}
            className="cursor-pointer group"
          >
            <div className="w-full aspect-square rounded-xl flex items-center justify-center mb-2 shadow-lg group-hover:scale-105 transition-transform border border-cyan-400/20 group-active:scale-95" style={{ background: 'linear-gradient(135deg, #2193b0 0%, #6dd5ed 100%)' }}>
              <span className="material-symbols-outlined text-5xl text-white" style={{ fontVariationSettings: "'FILL' 1" }}>offline_pin</span>
            </div>
            <p className="text-sm font-bold text-white truncate">Offline Downloads</p>
            <p className="text-xs text-cyan-300">{offlineTracks.length} cached</p>
          </div>

          {/* User playlists */}
          {playlists.map(pl => (
            <div key={pl.id} onClick={() => openPlaylist(pl)} className="cursor-pointer group">
              <div className="w-full aspect-square rounded-xl overflow-hidden mb-2 shadow-lg group-hover:scale-105 transition-transform group-active:scale-95">
                <PlaylistCover cover={pl.cover} size="lg" />
              </div>
              <p className="text-sm font-bold text-white truncate">{pl.name}</p>
              <p className="text-xs text-white/50">Playlist</p>
            </div>
          ))}
        </div>
      </section>

      {/* Cover picker for new playlist */}
      {showCoverPicker && (
        <CoverPickerModal
          current={newPlaylistCover}
          onSave={c => setNewPlaylistCover(c)}
          onClose={() => setShowCoverPicker(false)}
        />
      )}
    </div>
  );
}
