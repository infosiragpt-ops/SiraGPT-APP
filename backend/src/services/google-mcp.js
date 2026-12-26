const { google } = require('googleapis');
const { OAuth2Client } = require('google-auth-library');

const MOST_TEXT = 15_000;

/** What a model can do with the person's Google Calendar and Google Drive (connected-app-turn.js). */
class GoogleMCPService {
    _getGoogleAPIClient(tokens) {
        const auth = new OAuth2Client({
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        });
        
        // Ensure tokens are in the correct format for Google OAuth2Client
        const credentials = {
            access_token: tokens.accessToken || tokens.access_token,
            refresh_token: tokens.refreshToken || tokens.refresh_token,
            token_type: tokens.tokenType || tokens.token_type || 'Bearer',
            expiry_date: tokens.expiresAt || tokens.expiry_date,
            scope: tokens.scope
        };
        
        console.log('Setting Google Services credentials:', { 
            hasAccessToken: !!credentials.access_token,
            hasRefreshToken: !!credentials.refresh_token,
            expiryDate: credentials.expiry_date ? new Date(credentials.expiry_date) : 'none',
            scope: credentials.scope
        });
        
        if (!credentials.access_token) {
            throw new Error('Google Services credentials not properly set. Missing access token.');
        }
        
        auth.setCredentials(credentials);
        return {
            calendar: google.calendar({ version: 'v3', auth }),
            drive: google.drive({ version: 'v3', auth }),
        };
    }

    async listCalendarEvents(apiClient, { from, to, query } = {}) {
        try {
            const start = from ? new Date(from) : new Date();
            const end = to ? new Date(to) : new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
            const res = await apiClient.calendar.events.list({
                calendarId: 'primary',
                timeMin: start.toISOString(),
                timeMax: end.toISOString(),
                ...(query ? { q: query } : {}),
                maxResults: 50,
                singleEvents: true,
                orderBy: 'startTime',
            });
            return (res.data.items || []).map(({ id, summary, start: begins, end: ends, location }) => ({
                id, summary, start: begins?.dateTime || begins?.date, end: ends?.dateTime || ends?.date, location,
            }));
        } catch (error) {
            console.error("Error al listar los eventos del calendario: ", error.message);
            return "Ocurrió un error al obtener los eventos del calendario.";
        }
    }
    async updateCalendarEvent(apiClient, { eventId, summary, description, startTime, endTime }, timeZone) {
        try {
            if (!eventId) {
                return "No se proporcionó el Event ID. Primero liste los eventos y luego indique el ID.";
            }
            const calendar = apiClient.calendar;

            // Primero obtener los detalles existentes del evento
            const existingEvent = await calendar.events.get({
                calendarId: 'primary',
                eventId: eventId,
            });

            // Actualizar únicamente los campos proporcionados por el usuario
            const eventPatch = {
                summary: summary || existingEvent.data.summary,
                description: description || existingEvent.data.description,
                start: {
                    dateTime: startTime || existingEvent.data.start.dateTime,
                    timeZone: timeZone
                },
                end: {
                    dateTime: endTime || existingEvent.data.end.dateTime,
                    timeZone: timeZone
                },
            };

            const res = await calendar.events.patch({
                calendarId: 'primary',
                eventId: eventId,
                resource: eventPatch,
            });

            return `El evento '${res.data.summary}' se actualizó correctamente.`;

        } catch (error) {
            console.error("Error al actualizar el evento del calendario: ", error.message);
            return "Ocurrió un error al actualizar el evento. Es posible que el Event ID sea incorrecto.";
        }
    }
    async deleteCalendarEvent(apiClient, { eventId }) {
        try {
            if (!eventId) {
                return "No se proporcionó el Event ID. Primero liste los eventos y luego indique el ID.";
            }
            const calendar = apiClient.calendar;
            await calendar.events.delete({
                calendarId: 'primary',
                eventId: eventId,
            });
            return `El evento con Event ID ${eventId} se eliminó correctamente.`;
        } catch (error) {
            console.error("Error al eliminar el evento del calendario: ", error.message);
            return "Ocurrió un error al eliminar el evento.";
        }
    }

    // b. Google Calendar: crear un nuevo evento
    async createCalendarEvent(apiClient, { summary, description, startTime, endTime }, timeZone) {
        try {
            const calendar = apiClient.calendar;
            const event = {
                summary,
                description,
                start: { dateTime: startTime, timeZone: timeZone },
                end: { dateTime: endTime, timeZone: timeZone },
            };

            const res = await calendar.events.insert({ calendarId: 'primary', resource: event });
            return `El evento se creó correctamente. Nombre del evento: '${res.data.summary}'`;
        } catch (error) {
            console.error("Error al crear el evento del calendario: ", error);
            return "Ocurrió un error al crear el evento. El formato de hora debe ser ISO 8601 (por ejemplo, 2025-12-31T14:00:00).";
        }
    }

    // c. Google Drive: listar archivos
    async listDriveFiles(apiClient, { query }) {
        try {
            const res = await apiClient.drive.files.list({
                ...(query ? { q: query } : { orderBy: 'modifiedTime desc' }),
                pageSize: 10,
                fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, webViewLink)',
            });
            return res.data.files?.length ? res.data.files : "No se encontraron archivos en su Google Drive que coincidan con esta búsqueda.";
        } catch (error) {
            console.error("Error al listar los archivos de Drive: ", error.message);
            return "Ocurrió un error al obtener los archivos desde Drive.";
        }
    }

    async createGoogleDoc(apiClient, { title, content }) {
        try {
            const drive = apiClient.drive;
            const fileMetadata = {
                name: title,
                mimeType: 'application/vnd.google-apps.document',
            };
            const media = {
                mimeType: 'text/plain',
                body: content,
            };
            const res = await drive.files.create({
                resource: fileMetadata,
                media: media,
                fields: 'id, webViewLink',
            });
            return `El Google Doc "${title}" se creó correctamente. Link: ${res.data.webViewLink}`;
        } catch (error) {
            console.error("Error al crear el Google Doc: ", error);
            return "Ocurrió un error al crear el Google Doc.";
        }
    }

    async getFileDetails(apiClient, { fileId }) {
        try {
            const drive = apiClient.drive;
            const res = await drive.files.get({
                fileId: fileId,
                fields: 'id, name, mimeType, createdTime, modifiedTime, owners, webViewLink, size, capabilities',
            });
            return JSON.stringify(res.data);
        } catch (error) {
            console.error("Error al obtener los detalles del archivo:", error);
            return "Ocurrió un error al obtener los detalles del archivo.";
        }
    }

    // d. Google Drive: obtener el contenido del archivo
    async getFileContent(apiClient, { fileId }) {
        try {
            const { files } = apiClient.drive;
            // A Google document has no bytes of its own: it is exported.
            const { data: { mimeType = '' } } = await files.get({ fileId, fields: 'mimeType' });
            const exported = {
                'application/vnd.google-apps.document': 'text/plain',
                'application/vnd.google-apps.presentation': 'text/plain',
                'application/vnd.google-apps.spreadsheet': 'text/csv',
            }[mimeType];
            const { data } = exported ? await files.export({ fileId, mimeType: exported }) : await files.get({ fileId, alt: 'media' });
            return typeof data === 'string' ? data.slice(0, MOST_TEXT) : "El contenido del archivo no está en formato de texto.";
        } catch (error) {
            console.error("Error al obtener el contenido del archivo:", error.message);
            return "Ocurrió un error al obtener el contenido del archivo.";
        }
    }

    /** The tools of a turn, over the account of these tokens. */
    tools(tokens, timeZone) {
        const account = this._getGoogleAPIClient(tokens);
        const tool = (name, description, fields, required, action) => ({
            name,
            description,
            parameters: {
                type: 'object',
                properties: Object.fromEntries(Object.entries(fields).map(([field, about]) => [field, { type: 'string', description: about }])),
                required,
            },
            execute: (args) => action.call(this, account, args, timeZone),
        });
        const event = {
            summary: 'Title.',
            description: 'What it is about.',
            startTime: 'Start, ISO 8601.',
            endTime: 'End, ISO 8601.',
        };
        const eventId = 'The id that list_calendar_events gave. Never invent it.';
        const fileId = 'The id that list_drive_files gave.';
        return [
            tool('list_calendar_events', 'Events of the calendar of the person: the next 7 days, or those between two moments.',
                { from: 'First moment, ISO 8601.', to: 'Last moment, ISO 8601.', query: 'Words that the event says.' }, [], this.listCalendarEvents),
            tool('create_calendar_event', 'Creates an event.', event, ['summary', 'startTime', 'endTime'], this.createCalendarEvent),
            tool('update_calendar_event', 'Changes an event: only the fields that are given.', { eventId, ...event }, ['eventId'], this.updateCalendarEvent),
            tool('delete_calendar_event', 'Deletes an event.', { eventId }, ['eventId'], this.deleteCalendarEvent),
            tool('list_drive_files', 'Searches Google Drive; without a query, the latest files.',
                { query: "The `q` of the Drive API: \"name contains 'ventas'\", \"mimeType = 'application/pdf'\", \"fullText contains 'contrato'\", \"modifiedTime > '2026-12-01T00:00:00'\", joined with and / or." }, [], this.listDriveFiles),
            tool('get_file_details', 'Owner, dates, size and link of a file.', { fileId }, ['fileId'], this.getFileDetails),
            tool('get_file_content', 'The text of a file: documents, sheets and slides of Google, and text files.', { fileId }, ['fileId'], this.getFileContent),
            tool('create_google_doc', 'Creates a Google Doc.', { title: 'Its title.', content: 'Its text.' }, ['title', 'content'], this.createGoogleDoc),
        ];
    }

    /** What the model is told about them. */
    system(timeZone) {
        return `The person turned on their Google Calendar and Google Drive for this message. It is ${new Date().toLocaleString('en-US', { timeZone })} for them (${timeZone}): work out «tomorrow at 5pm» from there, as ISO 8601 in that time zone.
Change or delete an event only when the person asks for it and you know which one: list the events first, and if several could be it, ask which.`;
    }
}

module.exports = new GoogleMCPService();
