import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { supabase } from '../lib/supabase';
import { usePlayer, Track } from '../context/PlayerContext';
import { buildSharedPlaylistUrl } from '../lib/shareUtils';
import { getCustomApiBase } from '../lib/offlineCache';

export default function Create() {
  const [showImportModal, setShowImportModal] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importTitle, setImportTitle] = useState('');
  const [importArtist, setImportArtist] = useState('');
  const [apifyToken, setApifyToken] = useState(() => {
    try { return localStorage.getItem('mytune_apify_token') || ''; } catch { return ''; }
  });
  const [showTokenField, setShowTokenField] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  const [pendingLocalFile, setPendingLocalFile] = useState<File | null>(null);
  const [localTitle, setLocalTitle] = useState('');
  const [localArtist, setLocalArtist] = useState('');
  const [isUploading, setIsUploading] = useState(false);

  const [instaSongs, setInstaSongs] = useState<any[]>([]);
  const { currentTrack, playQueue } = usePlayer();

  const loadInstaSongs = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: pl } = await supabase
        .from('playlists')
        .select('id')
        .eq('user_id', user.id)
        .ilike('name', 'Insta Songs')
        .limit(1);
      if (pl && pl.length > 0) {
        const { data: tracks } = await supabase
          .from('playlist_tracks')
          .select('*')
          .eq('playlist_id', pl[0].id)
          .order('created_at', { ascending: false });
        if (tracks) setInstaSongs(tracks);
      }
    } catch {}
  };

  useEffect(() => {
    loadInstaSongs();
  }, []);

  const shareInstaLibrary = async () => {
    if (!instaSongs.length) {
      toast('Extract at least one Insta song first!');
      return;
    }
    const { data: { user } } = await supabase.auth.getUser();
    const sharedBy =
      user?.user_metadata?.username ||
      user?.user_metadata?.full_name ||
      user?.email?.split('@')[0] ||
      'friend';

    const tracks: Track[] = instaSongs.map(t => ({
      id: t.track_id || t.id,
      title: t.title,
      artist: t.artist,
      cover_url: t.cover_url,
      preview_url: t.preview_url || '',
    }));

    const url = buildSharedPlaylistUrl({
      name: 'Insta Songs',
      cover: 'og',
      sharedBy,
      tracks,
    });

    try {
      if (navigator.share) {
        await navigator.share({
          title: 'Insta Songs — MyTune',
          text: 'Listen to my extracted Insta Songs on MyTune 🎧',
          url,
        });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Insta Songs link copied! Share with friends 💜');
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        await navigator.clipboard?.writeText(url).catch(() => {});
        toast.success('Insta Songs link copied!');
      }
    }
  };

  const addTrackToNamedPlaylist = async (
    userId: string,
    playlistName: string,
    track: { track_id: string; title: string; artist: string; cover_url: string; preview_url: string }
  ) => {
    let playlistId: string | null = null;
    const { data: existingPlaylists } = await supabase
      .from('playlists')
      .select('id')
      .eq('user_id', userId)
      .ilike('name', playlistName)
      .limit(1);

    if (existingPlaylists && existingPlaylists.length > 0) {
      playlistId = existingPlaylists[0].id;
    } else {
      const { data: newPlaylist, error: playlistError } = await supabase
        .from('playlists')
        .insert({ user_id: userId, name: playlistName })
        .select()
        .single();
      if (!playlistError && newPlaylist) {
        playlistId = newPlaylist.id;
      }
    }

    if (playlistId) {
      await supabase.from('playlist_tracks').insert({
        playlist_id: playlistId,
        user_id: userId,
        track_id: track.track_id,
        title: track.title,
        artist: track.artist,
        cover_url: track.cover_url,
        preview_url: track.preview_url,
      });
    }
  };

  const handleImport = async () => {
    const rawInput = importUrl.trim();
    const extractedUrlMatch = rawInput.match(/https?:\/\/[^\s]+/i);
    const trimmedUrl = extractedUrlMatch ? extractedUrlMatch[0] : rawInput;
    const isInstagram = trimmedUrl.includes('instagram.com') || trimmedUrl.includes('instagr.am');
    let finalTitle = importTitle.trim();
    let finalArtist = importArtist.trim();
    let finalCoverUrl = `https://picsum.photos/seed/${Date.now()}/500/500`;

    if (!trimmedUrl) { toast.error('Please paste a valid link.'); return; }
    if (!/^https?:\/\//i.test(trimmedUrl)) { toast.error('Link must start with http:// or https://'); return; }
    if (!isInstagram && !finalTitle) { toast.error('Please give this song a title.'); return; }
    setIsImporting(true);

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not logged in');

      let finalAudioUrl = trimmedUrl;

      if (isInstagram) {
        try {
          const customBase = getCustomApiBase();
          const hostedBase = 'https://mytune-gamma.vercel.app';
          const isSameHostAsHosted =
            typeof window !== 'undefined' && window.location.origin === hostedBase;
          const baseCandidates = Array.from(
            new Set([customBase, isSameHostAsHosted ? '' : hostedBase].filter((b) => b !== undefined))
          );

          let instaRes: Response | null = null;
          let activeBase = customBase;
          let lastFetchError: any = null;

          for (const candidateBase of baseCandidates) {
            try {
              const res = await fetch(`${candidateBase}/api/insta`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  url: trimmedUrl,
                  ...(apifyToken.trim() ? { apifyToken: apifyToken.trim() } : {}),
                }),
              });
              instaRes = res;
              activeBase = candidateBase;
              if (res.status !== 502 && res.status !== 503 && res.status !== 504) {
                break;
              }
            } catch (networkErr) {
              lastFetchError = networkErr;
            }
          }

          if (!instaRes) {
            throw new Error(
              lastFetchError?.message
                ? `Could not connect to extractor server (${lastFetchError.message}). Check your internet and try again.`
                : 'Could not connect to extractor server. Check your internet and try again.'
            );
          }

          const instaData = await instaRes.json().catch(() => ({}));
          if (!instaRes.ok) {
            if (instaRes.status === 401) setShowTokenField(true);
            throw new Error(instaData?.error || `Instagram extraction failed (HTTP ${instaRes.status})`);
          }

          if (instaData?.usedServerFallback && apifyToken.trim()) {
            setApifyToken('');
            try { localStorage.removeItem('mytune_apify_token'); } catch {}
            toast('Your old saved Apify token failed — used server token instead.');
          }

          if (!finalTitle) finalTitle = instaData.suggestedTitle || `Insta Reel ${new Date().toLocaleDateString()}`;
          if (!finalArtist) finalArtist = instaData.suggestedArtist || 'Instagram Audio';
          if (instaData.coverUrl) finalCoverUrl = instaData.coverUrl;

          // Fetch media bytes through our CORS-free proxy first, fallback cleanly to direct URL on network or HTTP errors
          let mediaRes: Response | null = null;
          const mediaUrlsToTry = [
            instaData.proxyPath ? `${activeBase}${instaData.proxyPath}` : '',
            instaData.proxyPath && activeBase !== hostedBase ? `${hostedBase}${instaData.proxyPath}` : '',
            instaData.videoUrl || '',
          ].filter(Boolean);

          for (const mediaCandidate of mediaUrlsToTry) {
            try {
              const candidateRes = await fetch(mediaCandidate);
              if (candidateRes.ok) {
                mediaRes = candidateRes;
                break;
              }
            } catch {
              // Try next media URL candidate
            }
          }
          if (!mediaRes) throw new Error('Failed to download Instagram media stream');

          const audioBlob = await mediaRes.blob();
          const fileName = `insta-${Date.now()}.mp4`;
          const { error: uploadError } = await supabase.storage
            .from('audio')
            .upload(fileName, audioBlob, { contentType: audioBlob.type || 'video/mp4' });

          if (uploadError) {
            if (uploadError.message.toLowerCase().includes('bucket')) {
              throw new Error('Supabase Storage bucket "audio" not found.');
            }
            throw uploadError;
          }

          const { data: publicData } = supabase.storage.from('audio').getPublicUrl(fileName);
          finalAudioUrl = publicData.publicUrl;
        } catch (extractionError: any) {
          console.warn('Extraction failed:', extractionError);
          toast.error(extractionError?.message || 'Instagram extraction failed. Try Local File Upload instead.');
          setIsImporting(false);
          return;
        }
      }

      const newTrack = {
        user_id: user.id,
        track_id: `custom-${Date.now()}`,
        title: finalTitle || 'Untitled Track',
        artist: finalArtist || 'Unknown Artist',
        cover_url: finalCoverUrl,
        preview_url: finalAudioUrl,
      };

      const { error } = await supabase.from('library').insert(newTrack);
      if (error) throw error;

      if (isInstagram) {
        await addTrackToNamedPlaylist(user.id, 'Insta Songs', newTrack);
        await loadInstaSongs();
      }

      toast.success('Saved to Library & "Insta Songs"! 🎧');
      setShowImportModal(false);
      setImportUrl('');
      setImportTitle('');
      setImportArtist('');
    } catch (err: any) {
      toast.error('Error importing track: ' + (err?.message || 'Unknown error'));
    } finally {
      setIsImporting(false);
    }
  };

  const handleLocalFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPendingLocalFile(file);
    setLocalTitle(file.name.replace(/\.[^/.]+$/, ''));
    setLocalArtist('Local Artist');
    e.target.value = '';
  };

  const handleConfirmLocalUpload = async () => {
    if (!pendingLocalFile) return;
    const title = localTitle.trim();
    if (!title) {
      toast.error('Please enter a song title.');
      return;
    }

    setIsUploading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not logged in');

      const safeFileName = pendingLocalFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const fileName = `local-${Date.now()}-${safeFileName}`;
      const { error: uploadError } = await supabase.storage
        .from('audio')
        .upload(fileName, pendingLocalFile, { contentType: pendingLocalFile.type || 'audio/mpeg' });

      if (uploadError) throw uploadError;

      const { data: publicData } = supabase.storage.from('audio').getPublicUrl(fileName);
      const audioUrl = publicData.publicUrl;

      const newTrack = {
        user_id: user.id,
        track_id: `custom-${Date.now()}`,
        title,
        artist: localArtist.trim() || 'Local Artist',
        cover_url: `https://picsum.photos/seed/${Date.now()}/500/500`,
        preview_url: audioUrl,
      };

      const { error } = await supabase.from('library').insert(newTrack);
      if (error) throw error;

      await addTrackToNamedPlaylist(user.id, 'Local Uploads', newTrack);

      toast.success('Uploaded & saved to "Local Uploads" playlist!');
      setPendingLocalFile(null);
      setLocalTitle('');
      setLocalArtist('');
    } catch (err: any) {
      toast.error('Error uploading file: ' + (err?.message || 'Unknown error'));
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="inner-scroll h-full overflow-y-auto px-4 pt-5 pb-6 flex flex-col gap-6">

      {/* Hero Section */}
      <section className="flex flex-col items-center justify-center text-center pt-6 pb-4">
        <h2 className="text-3xl sm:text-4xl font-black mb-4" style={{ background: 'linear-gradient(135deg, #ffffff 0%, rgba(255,255,255,0.6) 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', backgroundClip: 'text' }}>
          Insta Downloader
        </h2>
        <p className="text-base text-white/55 max-w-sm mx-auto leading-relaxed">
          Extract songs directly from Instagram Reels and Posts to listen seamlessly in your playlists.
        </p>
      </section>

      {/* Creation Options - Two Bars */}
      <section className="flex flex-col gap-4 max-w-3xl mx-auto w-full">

        {/* Bar 1: Local File Upload */}
        <div className="group relative flex items-center justify-between p-4 sm:p-6 bg-[#1A1625] rounded-3xl hover:bg-[#252031] transition-all duration-500 shadow-xl overflow-hidden border border-white/5 hover:border-[#D2EA7C]/40 text-left w-full">
          <input
            type="file"
            accept="audio/*"
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-20"
            onChange={handleLocalFilePicked}
            disabled={isUploading}
          />
          <div className="absolute -left-10 -bottom-10 w-32 h-32 rounded-full blur-3xl opacity-10 group-hover:opacity-20 transition-opacity duration-500 bg-[#D2EA7C]" />

          <div className="relative z-10 flex items-center gap-4 sm:gap-6 flex-1 min-w-0">
            <div className="p-3 sm:p-4 rounded-2xl bg-[#110D17] border border-white/5 flex-shrink-0 flex items-center justify-center">
              <span className="material-symbols-outlined text-[32px] sm:text-[40px] text-[#D2EA7C]" style={{ fontVariationSettings: "'FILL' 1" }}>
                upload_file
              </span>
            </div>
            <div className="flex-1 min-w-0 pr-4">
              <h3 className="text-lg sm:text-xl font-bold text-white mb-1 group-hover:text-[#D2EA7C] transition-colors duration-300 truncate">
                {isUploading ? 'Uploading...' : 'Create Your Own Playlist'}
              </h3>
              <p className="text-xs sm:text-sm text-white/50 leading-relaxed hidden sm:block">
                Upload an MP3/WAV/M4A file directly from your device into your personal library forever.
              </p>
            </div>
          </div>

          <div className="relative z-10 flex-shrink-0">
            <div className="inline-flex items-center gap-2 px-4 sm:px-6 py-2 sm:py-3 rounded-full text-xs sm:text-sm font-bold uppercase tracking-wider text-black bg-[#D2EA7C] hover:bg-white active:scale-95 transition-all shadow-lg">
              Upload
              <span className="material-symbols-outlined text-sm sm:text-base hidden sm:block" style={{ fontVariationSettings: "'FILL' 1" }}>file_upload</span>
            </div>
          </div>
        </div>

        {/* Bar 2: Insta Songs (Extractor) */}
        <button
          onClick={() => setShowImportModal(true)}
          className="group relative flex items-center justify-between p-4 sm:p-6 bg-[#1A1625] rounded-3xl hover:bg-[#252031] transition-all duration-500 shadow-xl overflow-hidden border border-white/5 hover:border-white/20 text-left w-full"
        >
          <div className="absolute -right-10 -top-10 w-32 h-32 rounded-full blur-3xl opacity-5 group-hover:opacity-10 transition-opacity duration-500 bg-white" />

          <div className="relative z-10 flex items-center gap-4 sm:gap-6 flex-1 min-w-0">
            <div className="p-3 sm:p-4 rounded-2xl bg-[#110D17] border border-white/5 flex-shrink-0 flex items-center justify-center">
              <span className="material-symbols-outlined text-[32px] sm:text-[40px] text-white/70" style={{ fontVariationSettings: "'FILL' 1" }}>
                smart_toy
              </span>
            </div>
            <div className="flex-1 min-w-0 pr-4">
              <h3 className="text-lg sm:text-xl font-bold text-white mb-1 group-hover:text-white transition-colors duration-300 truncate">
                Insta Songs
              </h3>
              <p className="text-xs sm:text-sm text-white/50 leading-relaxed hidden sm:block">
                Paste an Instagram link to extract and save audio to your playlist.
              </p>
            </div>
          </div>

          <div className="relative z-10 flex-shrink-0">
            <div className="inline-flex items-center gap-2 px-4 sm:px-6 py-2 sm:py-3 rounded-full text-xs sm:text-sm font-bold uppercase tracking-wider text-white border border-white/25 group-hover:bg-white group-hover:text-black active:scale-95 transition-all">
              Extract
              <span className="material-symbols-outlined text-sm sm:text-base hidden sm:block" style={{ fontVariationSettings: "'FILL' 0" }}>link</span>
            </div>
          </div>
        </button>

      </section>

      {/* Saved Insta Songs + Share with Friends */}
      <section className="flex flex-col gap-3 max-w-3xl mx-auto w-full pb-28">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-lg font-black text-white">Your Insta Songs</h3>
            <p className="text-xs text-white/45">{instaSongs.length} saved tracks</p>
          </div>
          {instaSongs.length > 0 && (
            <div className="flex items-center gap-2">
              <button
                onClick={() => {
                  const q: Track[] = instaSongs.map(t => ({
                    id: t.track_id || t.id,
                    title: t.title,
                    artist: t.artist,
                    cover_url: t.cover_url,
                    preview_url: t.preview_url || '',
                  }));
                  playQueue(q, 0);
                }}
                className="px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/15 text-white text-xs font-bold flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-base" style={{ fontVariationSettings: "'FILL' 1" }}>play_arrow</span>
                Play All
              </button>
              <button
                onClick={shareInstaLibrary}
                className="px-3.5 py-2 rounded-full bg-[#D2EA7C] text-black text-xs font-extrabold flex items-center gap-1 active:scale-95 transition-transform"
              >
                <span className="material-symbols-outlined text-base">share</span>
                Share with Friends
              </button>
            </div>
          )}
        </div>

        {instaSongs.length === 0 ? (
          <div className="glass-card p-5 text-center text-white/40 text-sm">
            No Insta songs yet — paste an Instagram Reel link above to extract and share with friends!
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {instaSongs.map((track, i) => {
              const isActive = currentTrack?.id === (track.track_id || track.id);
              return (
                <div
                  key={track.id}
                  onClick={() => {
                    const q: Track[] = instaSongs.map(t => ({
                      id: t.track_id || t.id,
                      title: t.title,
                      artist: t.artist,
                      cover_url: t.cover_url,
                      preview_url: t.preview_url || '',
                    }));
                    playQueue(q, i);
                  }}
                  className={`flex items-center gap-3 p-2.5 rounded-xl cursor-pointer transition-colors ${isActive ? 'bg-[#D2EA7C]/15' : 'bg-[#1A1625]/70 hover:bg-white/5'}`}
                >
                  <img src={track.cover_url} alt="" className="w-11 h-11 rounded-lg object-cover flex-shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm font-bold truncate ${isActive ? 'text-[#D2EA7C]' : 'text-white'}`}>{track.title}</p>
                    <p className="text-xs text-white/50 truncate">{track.artist}</p>
                  </div>
                  <span className="material-symbols-outlined text-[#D2EA7C] text-xl" style={{ fontVariationSettings: "'FILL' 1" }}>
                    {isActive ? 'graphic_eq' : 'play_circle'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Local Upload Metadata Modal */}
      {pendingLocalFile && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[200] flex items-center justify-center p-4" onClick={() => !isUploading && setPendingLocalFile(null)}>
          <div className="bg-[#1A1625] border border-white/10 p-6 rounded-3xl w-full max-w-md shadow-2xl flex flex-col gap-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-2xl font-black text-white flex items-center gap-2">
              <span className="material-symbols-outlined text-[#D2EA7C]">audio_file</span>
              Upload Song
            </h3>
            <p className="text-xs text-white/40 truncate">File: {pendingLocalFile.name}</p>

            <input
              value={localTitle}
              onChange={e => setLocalTitle(e.target.value)}
              placeholder="Song Title (Required)"
              className="w-full bg-[#110D17] border border-[#D2EA7C]/30 rounded-xl p-3 text-white placeholder-white/30 focus:outline-none focus:border-[#D2EA7C] transition-colors"
              autoFocus
            />
            <input
              value={localArtist}
              onChange={e => setLocalArtist(e.target.value)}
              placeholder="Artist Name (Optional)"
              className="w-full bg-[#110D17] border border-white/10 rounded-xl p-3 text-white placeholder-white/30"
            />

            <div className="flex gap-3 mt-2">
              <button
                onClick={() => setPendingLocalFile(null)}
                disabled={isUploading}
                className="flex-1 py-3 rounded-xl bg-white/10 text-white font-bold hover:bg-white/20 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmLocalUpload}
                disabled={isUploading}
                className="flex-1 py-3 rounded-xl bg-[#D2EA7C] text-black font-bold hover:opacity-90 disabled:opacity-50"
              >
                {isUploading ? 'Uploading...' : 'Save Track'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[200] flex items-center justify-center p-4" onClick={() => !isImporting && setShowImportModal(false)}>
          <div className="bg-[#1A1625] border border-white/10 p-6 rounded-3xl w-full max-w-md shadow-2xl flex flex-col gap-4" onClick={e => e.stopPropagation()}>
            <h3 className="text-2xl font-black text-white flex items-center gap-2">
              <span className="material-symbols-outlined text-[#D2EA7C]">smart_toy</span>
              Insta Extractor
            </h3>
            <p className="text-sm text-white/60 leading-relaxed">Paste an Instagram Reel URL. We'll extract the audio stream and save it to your library forever.</p>

            <input
              value={importUrl} onChange={e => setImportUrl(e.target.value)}
              placeholder="Instagram Reel Link (e.g. https://www.instagram.com/reel/...)"
              className="w-full bg-[#110D17] border border-[#D2EA7C]/30 rounded-xl p-3 text-white placeholder-white/30 focus:outline-none focus:border-[#D2EA7C] transition-colors"
            />
            <input
              value={importTitle} onChange={e => setImportTitle(e.target.value)}
              placeholder="Song title (auto-detected for Instagram Reels)"
              className="w-full bg-[#110D17] border border-white/10 rounded-xl p-3 text-white placeholder-white/30"
            />
            <input
              value={importArtist} onChange={e => setImportArtist(e.target.value)}
              placeholder="Artist Name or Editor... (Optional)"
              className="w-full bg-[#110D17] border border-white/10 rounded-xl p-3 text-white placeholder-white/30"
            />

            {showTokenField ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex gap-2">
                  <input
                    value={apifyToken}
                    onChange={e => {
                      const val = e.target.value;
                      setApifyToken(val);
                      try {
                        if (val.trim()) localStorage.setItem('mytune_apify_token', val.trim());
                        else localStorage.removeItem('mytune_apify_token');
                      } catch {}
                    }}
                    placeholder="Optional override token (apify_api_...)"
                    className="flex-1 bg-[#110D17] border border-[#C8F560]/40 rounded-xl p-3 text-white placeholder-white/30 text-xs"
                  />
                  {apifyToken && (
                    <button
                      type="button"
                      onClick={() => {
                        setApifyToken('');
                        try { localStorage.removeItem('mytune_apify_token'); } catch {}
                        setShowTokenField(false);
                      }}
                      className="px-3 rounded-xl bg-white/10 text-white/80 hover:bg-white/20 text-xs font-bold"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-white/45">Server Apify token is already active. Leave blank unless you want to override it on this device.</p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowTokenField(true)}
                className="self-start text-xs text-white/45 hover:text-[#C8F560] underline"
              >
                {apifyToken ? 'Using custom Apify Token (Edit / Reset)' : 'Override Apify Token (Optional)'}
              </button>
            )}

            <div className="flex gap-3 mt-2">
              <button onClick={() => setShowImportModal(false)} disabled={isImporting} className="flex-1 py-3 rounded-xl bg-white/10 text-white font-bold hover:bg-white/20 disabled:opacity-50">Cancel</button>
              <button onClick={handleImport} disabled={isImporting} className="flex-1 py-3 rounded-xl bg-[#D2EA7C] text-black font-bold hover:opacity-90 disabled:opacity-50">
                {isImporting ? 'Importing...' : 'Save Track'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
