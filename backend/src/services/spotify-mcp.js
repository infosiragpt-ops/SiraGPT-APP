const SpotifyWebApi = require('spotify-web-api-node');
const { encrypt, decrypt } = require('../utils/encryption');
const prisma = require('../config/database');
const {
  signOAuthState,
  verifyOAuthState,
} = require('./oauth-state');
const { getSpotifyCallbackURL } = require('../config/oauth-url-policy');
const { answerWithApp } = require('./connected-app-turn');

// OAuth `state` must be a SIGNED token, not the bare userId — otherwise an
// attacker who completes the consent flow can tamper `state` to a victim's id
// and overwrite the victim's stored Spotify tokens (account-linking CSRF).
// Mirrors github-oauth.service.js signState/verifyState.
async function signState(userId) {
  return signOAuthState({
    userId: String(userId),
    service: 'spotify',
    redirectUri: getSpotifyCallbackURL(),
  });
}
async function verifyState(state) {
  try {
    const decoded = await verifyOAuthState(state, {
      service: 'spotify',
      redirectUri: getSpotifyCallbackURL(),
    });
    return decoded.userId;
  } catch (error) {
    if (error?.code === 'OAUTH_STATE_STORE_UNAVAILABLE') throw error;
    return null;
  }
}

/** A client keeps the tokens of its account inside: each request has its own. */
function spotifyFor(tokens = {}) {
  return new SpotifyWebApi({
    clientId: process.env.SPOTIFY_CLIENT_ID,
    clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
    redirectUri: getSpotifyCallbackURL(),
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
  });
}

// Defensive read for User.spotifyTokens. New writes are AES-CBC
// encrypted (format `<iv_hex>:<ciphertext_hex>`). Pre-fix rows were
// stored as plain JSON and start with `{`. Prefer decrypt; fall back
// to plaintext so existing connected users don't get forced through
// a re-auth flow — the next refresh write upgrades them transparently.
function readSpotifyTokens(stored) {
  if (typeof stored !== 'string' || stored.length === 0) {
    throw new Error('Empty Spotify tokens');
  }
  if (stored.startsWith('{')) {
    return JSON.parse(stored);
  }
  return JSON.parse(decrypt(stored));
}

const SPOTIFY_TURN = `The person turned on their Spotify for this message. You can search it and see what they played lately; you cannot play, save or change anything.
What you find is shown under your answer as cards: present it in one short sentence instead of repeating the list.`;

/** What a model reads of the songs, artists and playlists that were found; the cards carry the rest. */
const named = (found) => Object.fromEntries(Object.entries(found).map(([kind, items]) => [kind, items.filter(Boolean).map(({ name, artists, album, genres }) => ({
  name, artists: artists?.map((artist) => artist.name), album: album?.name, genres,
}))]));

const spotifyService = {
  async connect(userId) {
    const scopes = [
      'user-read-private',
      'user-read-email',
      'playlist-read-private',
      'user-library-read',
      'user-top-read',
      'user-read-playback-state',
      'user-modify-playback-state',
      'user-read-recently-played'
    ];
    const authorizeURL = spotifyFor().createAuthorizeURL(scopes, await signState(userId));
    return authorizeURL;
  },

  async handleCallback(code) {
    try {
      const data = await spotifyFor().authorizationCodeGrant(code);
      const { access_token, refresh_token } = data.body;
      return { access_token, refresh_token };
    } catch (error) {
      console.error('Error during Spotify callback:', error);
      throw new Error('Failed to handle Spotify callback');
    }
  },

  async makeSpotifyApiCall(client, apiCall, userId) {
    try {
      return await apiCall();
    } catch (error) {
      if (error.statusCode === 401) {
        console.log("Access token expired. Refreshing now...");
        try {
          const data = await client.refreshAccessToken();
          const newAccessToken = data.body['access_token'];
          console.log("New access token obtained.");

          client.setAccessToken(newAccessToken);

          const updatedTokens = {
            access_token: newAccessToken,
            refresh_token: client.getRefreshToken(),
          };
          await prisma.user.update({
            where: { id: userId },
            data: { spotifyTokens: encrypt(JSON.stringify(updatedTokens)) },
          });

          console.log("Retrying the original command with the new token...");
          return await apiCall();
        } catch (refreshError) {
          console.error("Could not refresh the access token!", refreshError);
          throw new Error("Could not refresh Spotify connection. Please reconnect manually.");
        }
      }
      console.error("A different error occurred:", error);
      throw new Error("An unexpected error occurred with Spotify.");
    }
  },

  async searchTracks(client, query, limit = 5) {
    const data = await client.searchTracks(query, { limit });
    return { tracks: data.body.tracks.items };
  },

  async searchArtists(client, query, limit = 5) {
    const data = await client.searchArtists(query, { limit });
    return { artists: data.body.artists.items };
  },

  async searchPlaylists(client, query, limit = 5) {
    const data = await client.searchPlaylists(query, { limit });
    return { playlists: data.body.playlists.items };
  },

  async getRecommendations(client, seedArtist, limit = 5) {
    const artistSearch = await client.searchArtists(seedArtist, { limit: 1 });
    if (!artistSearch.body.artists.items.length) {
      return { tracks: [] };
    }
    const artistId = artistSearch.body.artists.items[0].id;

    const data = await client.getRecommendations({ seed_artists: [artistId], limit });
    return { tracks: data.body.tracks };
  },

  async getRecentlyPlayed(client, limit = 20) {
    const data = await client.getMyRecentlyPlayedTracks({ limit });
    return { tracks: data.body.items.map(item => item.track) };
  },

  /** What a model can do with this account; `onFound` receives what the answer shows. */
  tools(client, userId, onFound) {
    const tool = (name, description, fields, action, usual = 5) => ({
      name,
      description,
      parameters: {
        type: 'object',
        properties: { ...fields, limit: { type: 'integer', minimum: 1, maximum: 50, description: `How many; ${usual} unless the person says.` } },
        required: Object.keys(fields),
      },
      execute: async ({ query, limit = usual }) => {
        const found = await this.makeSpotifyApiCall(client, () => action(query, limit), userId);
        if (Object.values(found).some(({ length }) => length)) onFound(found);
        return named(found);
      },
    });
    const query = { type: 'string', description: 'Names of songs, artists, albums or a mood, as they are written in Spotify.' };
    return [
      tool('search_tracks', 'Songs.', { query }, (words, limit) => this.searchTracks(client, words, limit)),
      tool('search_artists', 'Artists.', { query }, (words, limit) => this.searchArtists(client, words, limit)),
      tool('search_playlists', 'Playlists.', { query }, (words, limit) => this.searchPlaylists(client, words, limit)),
      tool('songs_like', 'Songs like those of an artist.', { query: { type: 'string', description: 'The artist.' } }, (artist, limit) => this.getRecommendations(client, artist, limit)),
      tool('recently_played', 'What the person played lately, the newest first.', {}, (_words, limit) => this.getRecentlyPlayed(client, limit), 20),
    ];
  },

  /** @param {{ chatId?: string|null, runtime: { client: object, provider: string, model: string }|null }} turn  its chat, and where the picked model runs */
  async processCommand(prompt, userId, { chatId, runtime }) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.spotifyTokens) {
      return { requiresConnection: true };
    }
    const client = spotifyFor(readSpotifyTokens(user.spotifyTokens));
    // What every search found, each thing once: «canciones de Shakira y de Rosalía» takes two.
    const shown = {};
    const onFound = (found) => {
      for (const [kind, items] of Object.entries(found)) {
        const before = shown[kind] || [];
        shown[kind] = [...before, ...items.filter((item) => item && !before.some(({ uri }) => uri === item.uri))];
      }
    };
    const generalResponse = await answerWithApp({
      runtime, userId, chatId, prompt, system: SPOTIFY_TURN, tools: this.tools(client, userId, onFound),
    });
    return { ...shown, generalResponse };
  },
};

module.exports = spotifyService;
module.exports.signState = signState;
module.exports.verifyState = verifyState;
