# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and improvement cycles follow a sequential number with the date the work landed.

## [Unreleased] — Agent integrity

### Fixed

- Picture requests are read as they were meant, and nobody pays for a picture they did not ask for.
  - **In doubt, the model that the person chose says which formats they want, before anything is painted.** «Un flyer para mi pollería, WhatsApp y Facebook Don Pepe» and «un flyer con foto, logo, precio y teléfono» painted, and charged, three pictures each; «ponle un sombrero y un cartel» repainted a photograph as an A3 poster, and «una foto de un celular sobre una mesa» came out as a phone wallpaper. The canvases that the sentence may be about are now numbered in one short question. A clear request does not wait for it, and without an answer they are read as before.
  - **What describes a piece, or says how to reach whoever sells, is not another picture.** «Una portada de Facebook para mi tienda, con fondo azul», «un flyer para mi bar, horizontal» and «un flyer para mi gimnasio, tamaño A4, con precios» were two pictures each, and so was any flyer or business card with «teléfono 987654321», «Facebook: Pollería Don Pepe» or «síguenos en Instagram». «Un post con mi número de celular» came out as a phone wallpaper, and «agrega mi número de teléfono» turned the whole picture into one. «Happy hour 2x1» and «3x2 en zapatos» are offers: an Instagram story with one is 1080 × 1920, and no longer a 2:1 landscape. A list is read whole («un post para Instagram y un logo» painted only the post). A diploma or a leaflet lies on the sheet that is named («un certificado, tamaño A4») and a work letter stands on it, «misa 9:20 am» is a time, and «hazla historia» is read. «En 4K» and «full HD» say how many pixels, and neither a second picture nor a shape: a portrait in 4K stands, as whoever words the picture says, and is no longer 16:9.
  - **A word of a format may be of something else.** «Hazme un flyer para vender mi auto, techo panorámico» lay down, «mi novia y yo en Times Square» was square, «una imagen con Proverbios 3:5» had that shape, «almuerzos a 8k, hazme un flyer» and «smart TV 4K en oferta, hazme un post» painted a second picture of 7680 or 3840 pixels, and «tarjetas madre Gigabyte» was a birthday card. What is sure is read now by the rules. No list of things would be complete, so any other word of a format that is said where nobody asks for one («puertas de 90x210», «un QR para WhatsApp», «covers para iPhone», «gladiadores romanos 16:9») is asked about, with both readings.
  - **Where it will be seen decides the canvas.** «Un flyer formato historia», «una invitación para mi estado» and «una portada con la foto de mis hijos, es para Facebook» are painted for that place, and «quiero que mi Facebook se vea profesional, hazme la portada» is the cover of that page. What a picture is for, what is written on it and what they sell are not the piece: «3 fotos para el menú de mi restaurante» were three menu pages, «ponle abajo: tarjetas y volantes» repainted the picture as a business card and as a flyer, and «hazme un flyer para mi imprenta: tarjetas, banners y volantes» painted a card and a banner, and no flyer. A logo for a network is its square profile picture, a birthday or thank-you card is a greeting card and not a business one, and lists written by lines, with numbers or marks in one line («1) un logo 2) un flyer»), or dictated with no commas («un flyer una historia y un post») are read whole, also with «baner» or «targeta».
  - **Pieces that are told one by one are those.** «Dos banners, uno para Facebook y otro para YouTube» painted, and charged, three, and so did «dos afiches, uno vertical y otro horizontal». «Una imagen para Facebook, vendo un sofá en buen estado» came out as a 9:16 story, because of the word «estado»; «ponle al banner mi página de Facebook» turned the picture into a cover; the cover of a school subject or of a recipe book was a 16:9 banner; «un banner 3x6» lies down with its own proportion, and a square cover for Facebook has 1080 pixels and no longer 624.
  - **A sheet has the size that they say.** «Menu 11x17 for my pizzeria», «500 flyers 8.5x11», «un volante 14x21» and «tarjetas 9x5» came out in the usual size of the piece, or in none; they are painted now in that one, at 300 dpi, unless it is the size of what they sell («we print 11x17 posters»). So are «un letrero de 2 metros de largo por 60 cm de alto», «un banner araña 80x180», «una lona de 2 x 1.50», «portada KDP 6x9», «foto carnet 4x4» and the photo of an American visa, which is two inches by two. «A menu for the TV of my restaurant» is 1920 × 1080 and not a sheet, the cover of a menu or of an essay is an A4 sheet and not a 16:9 banner, and a professional photo for LinkedIn is the square one of the profile.
  - **What is there already, or what they refuse, is not one more picture.** «Al flyer ponle mi número», «al afiche súbele el color» and «mi logo ponlo más grande» changed the shape of the picture that they were about, «agrégale mi logo, el precio y un sticker de oferta» repainted it as a sticker, and «no quiero que sea flyer, quiero que sea historia» was painted as a flyer. A change goes to the shape that they want and not to the one that it has: «pásalo de vertical a horizontal» stayed vertical, and «convierte esto en historia» or «con este diseño hazme una tarjeta» changed nothing. What is put on the picture says nothing of its shape: «ponle 2x1», «pon el precio en un cuadrado rojo» and «ponle que cuesta 4k» gave it another one, and «agrega las medidas y el precio» painted four.
  - **What a piece shows is not one more picture either.** «Un flyer con mi foto, mi logo y mis redes» painted, and charged, a logo beside the flyer; «un logo para mis redes sociales, Instagram y Facebook» is one logo, and «un flyer y un menú, horizontales» are those two, lying down, with no third one. «…, además una tarjeta de presentación» is heard as another piece.
  - **Every order of a change is read.** «Cambia el fondo a azul» and, in the next line or dictated without a comma, «hazla vertical» kept the old shape; «agrega el precio para imprimirla en a4» and «cambia el color en 4 versiones» are done whole. A flip («voltéala horizontalmente») no longer changes the canvas.
  - **What is counted in the scene is not how many pictures.** «Mi hija cumple 15 años, foto de ella» painted fifteen, and «nike air max 90 fotos de estudio» twenty, the most in one request. Ages, prices, people, dates, sizes («zapatillas talla 40, imagen», «12 inch poster of a cat»), model names, a sheet of stickers, several photos in one picture and the photos inside a flyer are one picture now. So is what is sold for a price: «un post de oferta 20 stickers por 10 soles» painted, and charged, twenty posts. When the number may be either, as in «un post con 4 fotos» (one, or a carousel), the model that words the picture decides, with the conversation in front of it. Any other amount is read as before («necesito para un cumpleaños 10 stickers», «7 días de fotos para mi página»).
  - **A mistyped order is still an order.** «geenra una imagen», «asme un logo», «ocupo un logo» (Mexico) and «hacé un logo» (Argentina) are now asked to the model the person picked. Nobody's words are changed.
  - **What reaches the image model when the rules write it.** «Dibújame un piano» was «Dibújame a guitar», «un gato 9:16» was «a cat exactly nine (9) distinct 16» and a sign that says «te amo» said «tea amo». The order is left out, figures are said as they were written, and about a hundred words have their own translation (bull, witch, volcano, waterfall, violin, young man…). What a sign says without quotes («que diga Dulce Hogar con flores») is no longer translated nor cut: the whole message reaches the image model, which used to get «diga Dulce Hogar con flores» without the word «logo». The name of somebody («para Rosa», «una gata llamada Luna») is not translated either, and «no le pongas texto» gives no words to write.

- Building a Word file of several long transcripts no longer freezes the server. A styling pass after pandoc searched for a run shape pandoc never writes, so it never changed a byte, but its nested scans took ~40 s for 10 recordings of 10 hours (minutes for more), blocking the API process and the media worker that shares it. It is removed; the remaining passes are linear (12 ms for 10 recordings, 49 ms for 50). pandoc now has a wall clock (`SIRAGPT_PANDOC_TIMEOUT_MS`, 2 min), and the reference document is written once per process to a content-addressed path, so concurrent conversions never read a half-written file.

### Added

- Every picture is checked and put right before it is delivered, in the Images route, in the chat and in social posts.
  - **Point by point.** While it is painted, the chosen model writes what has to be seen in it. The result is looked at against that list, its texts are copied and its things counted by a reader that does not know what they had to be, and each text is spelled again from its own crop, so «Mistrua» no longer passes for «Mistura» nor four llamas for three. The words of their own flyer or logo are right as it has them, accents and prices included, but a change that was asked for is never put back, and one that was not made is told also when it was asked for as «ponlo al doble». «7:00 PM» is «7 pm», an hour is not taken for the day with the same number nor a price for the years in business, the price of another dish is left alone, and a wrong number is put right once, in the line of its own text. A telephone or a mail that comes from their card is compared with the card.
  - **Put right in place.** What is wrong in a part is repaired there, over the picture itself: a line of text is replaced whole and nothing around it, so a face or a small line beside the title no longer comes half old and half new, and it is the right line also when whoever looked said it a line higher or lower. Its accents come with it, and a letter that the model changed in the line beside it does not. A thing is taken whole, also when it was painted beside its place, and a side that the model left unpainted stays as it was. What is wrong with all of it is painted again, saying what failed. The best attempt is delivered, not the last one (of two with something wrong in a text, the one with fewer wrong letters), and what is still wrong is told, with the order that fixes it as the first suggestion; in a social post it is noted with the post.
  - **Bounded cost.** The person pays for one picture. There is a second attempt for a plain fault and a third one only for what anyone can check, with one painting more at most when a close up does not fit; after ten attempts in a row that improved nothing, none for an hour. A slow or missing reader never holds a delivery.
  - **What was asked for reaches the image model.** «Al estilo de Cusco» or «Peruvian cumbia flyers» are no longer erased as if they were an artist, what is written in a picture («Ceviche al estilo de Doña Rosa») is painted letter by letter, a word in passing no longer changes the medium («una sala estilo japonés» is a room, and «un retrato estilo anime», anime), and when the chosen model does not answer the one that sees writes the picture. Pictures inside an answer are painted in high quality, and a small correction is planned as one.
  - **Whoever looks answers.** A model that reasons by default spent the room of its answer on it and nobody had looked; it is told not to, has its own time, and one that does not answer leaves its place to the next.
  - **Real transparency.** A new picture «sin fondo» is painted on a colour that is not in it, and that colour is taken off here with a clean edge, with any image model. Of «un logo sin fondo y una tarjeta», only the logo. What is asked next («ahora en azul») keeps it, unless it gets a background or goes on something.
  - **Measured.** `backend/scripts/run-picture-eval.js` tells how many known defects a real model finds and how many right pictures it takes for wrong.
- The document sandbox grew from 84 to 258 Python libraries across 20 professional fields, and every one of them is proven by a test before the image can ship.
  - **Fields covered now:** maps and GIS (geopandas, rasterio, pyproj, folium, h3), statistics (pingouin, lifelines, statsmodels, factor analysis, GARCH, auto-ARIMA), machine learning (scikit-learn, LightGBM, XGBoost, UMAP, HDBSCAN), optimization (OR-Tools, PuLP, CVXPY, HiGHS, Pyomo), finance (QuantLib, XIRR, technical indicators), chemistry/biology/astronomy (RDKit, Biopython, Astropy), images and vision (OpenCV, scikit-image), audio/video/music (librosa, soundfile, music21, MIDI, offline text-to-speech with espeak-ng, ffmpeg), NLP (NLTK with bundled data, spaCy with Spanish and English models, gensim), cryptography and signed PDFs (cryptography, PyNaCl, pyHanko, GnuPG), Jupyter notebooks (create, execute and convert offline), databases (DuckDB, SQLAlchemy, Polars, Arrow, HDF5, NetCDF), validation (phone numbers, national IDs, IBAN, fake data), LaTeX (TeX Live with Spanish, XeTeX, latexmk) and more.
  - **Nothing that was there is lost.** The 84 libraries, their exact pins, the precision and document proofs and the per-format smoke stay; `constraints.txt` freezes every package and dependency to the version CI tested, so the server builds the same image.
  - **One test per library.** `services/sandbox/runner/tests/` holds a pytest suite organised by field; each test produces a real file and reopens it with an independent reader. A coverage test fails the build when any catalog entry (library, command-line tool, Node module) has no test, so the agent is never told about something that does not work.
  - **The agent knows what it has.** The prompt lists the libraries by field, the bundled NLTK/spaCy data, recipes per deliverable (LaTeX to PDF, notebooks, GIS files, signed PDFs, speech, 3D, statistics reports…) and that the sandbox has no internet.
  - **Routing.** Requests for LaTeX, Jupyter notebooks, GeoJSON/shapefiles/GeoPackage, MusicXML, animated GIFs, signed PDFs and 7z archives now reach the document agent; the new formats download with their real media type.
  - **Trade-offs.** PyTorch/TensorFlow, Java tools, Chromium-based exporters, moviepy and svglib are left out (size or no Linux wheel); the image grows from 860 MB to about 2.4 GB and a cold build takes about 25 minutes, with rollback on failure.
- **Chat and Coding share one workspace.** Switch modes in `/agentes`, keep a draft with its conversation and review work across chats. The reader lets you compare sources, select repeated passages and prepare cited files. You can review saved memories and remove them by account.
- **Work on a copy of a document.** Choose a passage, cell range or slide, review the changes and download a separate file. Supported operations include Word comments, Excel formulas and presentation charts. The [format guide](docs/workspace-guide.md) explains the limits of SAV, Atlassian document JSON and REFI-QDA codebook exchange.
- **Check delivery after an interruption.** A pending edit with uncertain status pauses for review. The client checks the original receipt and keeps the next draft separate. The [local verification guide](docs/workspace-validation.md) covers the one-launch check, a deliberately duplicated request and account isolation.
- The chat stays live while a transcription runs in the background («te aviso aquí cuando termine»).
  - **Follow-ups that mean what they say.** While a recording transcribes, a question for the chat («¿cómo se explica la fotosíntesis?») or a «tradúcelo» about an answer written meanwhile stays with the chat instead of being folded into the transcription. A window in a follow-up cuts the transcript only when that part of the transcript is asked for: a question or a summary of a window reads it alone, two questions read both windows, and a translation of a moment translates it alone without an extra summary. «no lo analices», «no lo quiero en Word» and «sin subtítulos» take things back, and «en Word» or the names never swap the model that was asked to write the summary.
  - **Stop really stops it.** The Stop button stays available while the chat waits on a handed-off transcription. Pressing it closes the pending delivery, stops the transcription jobs of those recordings (unless another open request still needs them) and leaves one line in the chat: «Detuve la transcripción de…». Asking for it again resumes from where it stopped. Stop also stops the jobs while the turn is still waiting inline, before the hand-off. Two links handed off in one turn stop together, an analysis or translation in progress stops its calls at once instead of paying for every remaining chunk, a correction of a time range («revisa el minuto 12») stops with it, a recording that had already failed keeps its own reason, and a restart in the middle of a Stop finishes it instead of leaving the request open. A chat whose stop line never got posted is settled by the next Stop. A Stop the server could not record says so instead of «ya había terminado». Only the account and the chat that asked can stop a transcription: a branch of the chat or a shared chat saved in another account keeps the words of the hand-off but never waits on, or stops, the original. A stop line that cannot be posted (a database blip) keeps the request open and stopped until a later Stop or the background sweep posts it; a restart in the middle of a Stop still stops the jobs at once; a correction of a time range that survived the Stop (a deploy, another worker) ends before calling any provider; and asking again right after a Stop resumes the recording even when its stopped job is stuck after a deploy. Refusals are read as refusals: «no quiero subtítulos», «no necesito el Word», «nada de PDF», «sin Word ni PDF», «quita los subtítulos» or «no hace falta resumir» turn the thing down (also the automatic Word and subtitles of a long recording), reach a pending batch from the composer, and never start a paid analysis; a condition on a translation («no traduzcas los nombres propios») keeps it. A request that names a format («transcribe estos 100 audios en Word», «pasa estos audios a texto») or describes the class («la clase donde el profesor explica…») no longer runs an analysis of every file. Follow-up windows mean what they say: an open one runs to the end, a question or a summary of a stretch never cuts the transcript files, and a whole translation after a moment translates it all. A correction of one recording in a batch («revisa del minuto 12 al 15 de clase2») settles when that recording is delivered or stopped, instead of keeping Stop on for good. After «Detuve…», «retómala», «reanuda la transcripción» or «sigue transcribiendo las clases» resume the recordings without a paid analysis. A Stop stops its jobs once, so the sweep that later posts a missing stop line never stops a recording asked for again. Stopping a correction in one chat keeps the job a branch still waits on, Stop in an old branch no longer hides Stop in the original chat, and «Regenerar» on a reply about a closed job says it is closed. A Stop honoured in the middle of an analysis whose line could not be posted is reported as stopped and keeps Stop for the next press, and a stopped job never writes its note back over a recording asked for again. After a Stop, a summary or a question about the recordings already transcribed no longer restarts (and bills) the stopped ones: they resume only when the transcript is asked for again. Stop marks the recordings stopped at once, even when the job it aborts never gets to write, and the background recovery pass can no longer undo a Stop it crossed. A question next to an option the delivery already has («en Word y dime de qué trata la clase») is answered instead of being taken as already read, and a question about one moment no longer narrows a whole translation to five minutes. The Word of long transcripts is written back compressed: about 5 MB instead of 42 MB for 30 recordings of 10 hours. «ponlo en txt» while a batch transcribes no longer starts a paid analysis, «¿de qué trata?» or «hazme 5 preguntas» right after the hand-off reach the batch, and a recording asked for again a day after it was stopped is followed to the end. Naming «la transcripción» in a summary or a question no longer restarts the stopped recordings, ordinary words next to a format («lo quiero en Word, que es más fácil de editar») no longer start a paid analysis, «no la traduzcas porfa» takes the translation back, and first requests such as «transcríbelo y resúmemelo» or «dime cuáles son los temas» get the summary they ask for again. A Stop that hits a database outage before all its jobs stop is retried by the background sweep instead of being taken as done. After a Stop, «transcribe la clase 2» resumes only that recording («la clase 2» is never «Clase 20»), and «pasa a PDF las que ya están transcritas» resumes none. Translation follow-ups add up instead of replacing each other: a second moment joins the first as a stretch of its own (two moments far apart are translated each, never everything between them), one inside changes nothing, and only «tradúcela completa» translates the whole recording (before, naming the language again translated all of it, at a cost). Switching Word for PDF drops the Word instead of reporting «No pude generar Word», a format turned down never comes back, «Word no, PDF sí» is confirmed as one swap, and a failed recording whose audio was extracted in the browser keeps the name that was uploaded. After a Stop, «continúalo» or «continúa la clase» about something else asked in between continues that answer instead of restarting the recordings, while «retoma la transcripción» still works a few turns later and «retómala» after a summary of the recordings. «Por cierto, está en inglés», «Ojo: son 3 hablantes» and «Los nombres son: …» reach the pending transcription again, «el audio está en inglés y español» no longer starts a summary, and a resume or a change queued while the chat was busy waits for that chat instead of going to the plain chat. In a numbered batch, «revisa el minuto 12 de Clase 10» finds Clase 10 instead of asking which recording forever, and the chat's transcript tools name extracted audio after what was uploaded. «no traduzcas los audios» or «… de momento» takes a pending translation back again, and a condition such as «no traduzcas los nombres propios» or «deja las siglas sin traducir» keeps it and now reaches the translator. After a Stop with nothing else transcribed, «resúmela» or «¿de qué trata la clase?» resumes the recording instead of calling it a failure, and stopped recordings are reported as stopped («escribe «retómala»»). «sigue explicando la clase» stays in the chat. After a Stop, «transcribe la clase 2 y la 3» resumes both, «transcribe todas menos la clase 4» resumes all but that one, «la reunión 2» is never «Reunión», «reintenta los audios fallidos» never restarts a stopped recording, and «transcribe también la clase 3» or «retómalas» while the rest still transcribes resume them instead of answering «ya estoy transcribiendo» or adding a summary. Stopped recordings are named as such in the hand-off and in the delivery, and a turn that leaves them stopped is not reported as a failed task. «tradúcela completa» works without naming the language again, also after a moment asked in the first request; a «tradúcela» with no language anywhere asks which one instead of starting a summary. «no la traduzcas porfavor», «… para nada» or «… a ningún idioma» take the translation back and say so; «no lo traduzcas al inglés sino al francés» switches the language; «tradúcelo literal» or «deja las siglas en inglés» reach the translator and never start a summary; a moment in another language («traduce también al francés lo del minuto 30») is a second translation next to the first; and «transcribe lo del minuto 30» or «solo lo del minuto 10 al 20» no longer start a paid analysis. «mejor en PDF en lugar de Word», «en PDF en vez de Word» or «pasa el Word a PDF» swap the Word for a PDF instead of keeping the Word; «también en PDF» keeps the Word and adds the PDF, and each can be taken back alone; «ya no lo quiero en documento» or «sin documento» turn the document down instead of adding a Word. A Stop whose job stop fails for a moment (a database blip) no longer says «Detuve…» while that recording keeps transcribing and billing: the request stays open until the sweep stops it, and the sweep stops only what is left, never a recording asked for again. «mejor tradúcela al francés del minuto 10 al 20» switches the language instead of keeping and billing the English one; «ya no la traduzcas al francés» takes back only the French; and «tradúcela también al francés completa» translates all of it. «pásalo de Word a PDF» converts instead of delivering both documents; «el Word sí, el PDF no» and «solo en Word, el PDF no lo necesito» keep one; «también lo quiero en PDF» adds the PDF; and «también en PDF» keeps the automatic Word of a long recording. A recording whose Stop has not finished counts as stopped: a follow-up about the others never restarts it, «retómalas todas menos la clase 4» resumes it, and a stop already running never stops one asked for again. «retoma también los audios» or «retoma la junta» resume without a paid analysis, «continúalo» after an answer continues that answer, «qué bien, ponlo en Word» only notes the Word, and «retómalas» still works after another follow-up about the batch. A take-back that names every pending language drops them all, «también» always adds a language, a language added with no stretch follows a range set later, «solo en Word y PDF» keeps both, «el PDF también mándamelo» adds the PDF, a remark such as «el PDF no tiene portada» no longer changes the delivery, «la transcripción de mi PDF en Word» is about that PDF, a correction asked again after a Stop keeps running, «sigue con esta entrevista y dame los puntos importantes» gets the key points, «el resto de las grabaciones» resumes again, «retómalas todas» works after an answer, and «cuándo es el examen y pásalo a Word» is answered. «ya no la traduzcas al francés solo al inglés» keeps the English, naming two of three pending languages drops only those two, «cámbiame la traducción al francés» switches the language even next to «traduce también los títulos», «solo en Word y el PDF no lo mandes» keeps only the Word, «en Word también quiero el resumen» adds no PDF, «cómo vas, ponlo en Word» starts no analysis, «Retómala, la necesito para mi informe» resumes the transcript, «retómala» on a gap retry the Stop had not finished waits for the whole recording, and «pásame de PDF a Word el documento de mi tesis» stays in the chat. After a Stop, «retoma por favor la transcripción», «retoma de nuevo…» or «Sí, por favor, retómala» reach the stopped recording again, a resume reaches the recording the stop line names even if another audio or a PDF was sent while it transcribed, «escribe «retómala»» in a reply works as it says, and «sigue con el archivo» after asking for a spreadsheet stays about the spreadsheet. A question dictated without «?» («qué dice el profesor cuando habla en inglés») is answered instead of being taken as the language alone, and messages queued for a chat keep their order.
  - **A follow-up joins the work in progress.** A message sent while it transcribes («y tradúcelo al inglés», «en Word», «resúmelo», «con subtítulos», «solo del minuto 10 al 20», a question about the recording, names or the language) is folded into the pending delivery and answered at once with «Anotado: …». Before, it waited up to four minutes and then created a second delivery, so the user got two results. A follow-up can also take something back («ya no la traduzcas», «sin resumen»), «reintenta» re-queues the failed recordings for the same delivery, and an instruction no rule names is answered by the analysis. The analysis or translation of a background delivery runs on the model the user picked: without a connection it says so, instead of silently using another provider's model.
  - **No analysis nobody asked for.** A transcription request runs an analysis only when it names a deliverable (a summary, minutes, chapters, key points, a comparison, decisions…) or asks a real question about the recording. Before, ordinary words such as «todo lo que dicen», «del tema 3», «es para una tarea» or even «sistemas operativos» started a paid analysis of the whole batch, which on 100 long recordings ran out of calls and ended with «No pude terminar el análisis que pediste». Asking outright for the topics, study questions or what it says («dime los temas», «hazme 5 preguntas», «dime de qué trata») still gets the answer. A follow-up that only repeats what was already set («en Word» twice) adds nothing.
  - A delivery that fails for good now leaves a line in the chat too, so the live status never spins forever. One delivery holds a whole batch of up to 500 recordings (it stopped at 50).

- Transcription at scale: a pool of speech-to-text providers for batches of long recordings (100 videos of 10 hours).
  - **One ledger per provider, process-wide** (`transcription-governor`): every request of every job takes a permit (in-flight cap per provider, optional requests per minute and audio seconds per hour). A 429 seen by one job pauses that provider for every job and halves its effective cap; clean traffic earns the slots back.
  - **Spread scheduling:** a piece skips a provider that has no free slot right now for the next healthy one, so a batch flows across every configured provider instead of queueing behind the first; `TRANSCRIBE_SCHEDULING=ladder` restores the strict order.
  - **New rungs:** ElevenLabs Scribe v2 as a first-pass engine with speakers, AssemblyAI Universal and Deepgram Nova-3 (both with speakers), Mistral Voxtral opt-in (its own multipart adapter). Every rung is key-gated; the default order leads with the Spanish-accuracy leaders. With an existing `ELEVENLABS_API_KEY`, Scribe v2 becomes the paid first pass of every recording (`TRANSCRIBE_PROVIDERS=openai,groq,xai,local` opts out).
  - **Bounded waits:** every cloud request (long pieces, second opinions, short clips, dictation, link clips) takes the same permit; a piece waits for a provider slot at most the rate-limit wait (60 s for voice notes, 10 s for dictation) and then moves to the next rung without counting a failure, while the last live rung waits as long as it takes. A request that outlives its budget is a timeout, never the user's cancellation.
- Fast uploads for recordings: the `/agentes` composer extracts the audio of a video or large audio file in the browser before uploading it (Opus 16 kHz mono through WebCodecs; a 10-hour video travels as ≈ 108 MB instead of ≈ 3 GB), falls back to copying the audio track when the browser cannot encode Opus and to the original file when nothing usable comes out, uploads its sub-batches a few at a time instead of one after another (one or two extractions and at most four upload parts in flight in the whole tab, so the chat never waits behind an upload), and accepts 100 recordings per message. Videos under 100 MB or shorter than 20 minutes, silent tracks, audio that starts after the video and videos with audio tracks in several languages (or a commentary track) keep the original, so nothing the server does with a video is lost there, and attaching the same video again after its audio was uploaded sends it whole. The server records what each extracted audio stands for (`DocumentAnalysis.metadata.clientExtracted`), a video's extracted audio still gets the automatic subtitles of a video and its files carry the video's name, an extracted audio with no speech says that the subtitles and on-screen text stayed in the original video and how to send it, frame tools asked about such a video say that only its audio was uploaded, and one background delivery now holds a whole batch.
  - **Concurrency that follows the cloud:** the engine admits cloud-capable jobs through a pool on top of its two CPU slots, whisper.cpp processes of all long jobs share one cap, and the media queue grows from 2 to 8 concurrent recordings while work waits and a provider has capacity (back to 2 at once when none has).
  - Batches of 100 recordings; R2 downloads land on the data volume (`.media-scratch`) and stale scratch is swept.

- The document sandbox is now a complete offline workstation, so the agent can deliver almost any file, not just Office documents.
  - **What's installed:**
    - Python: ezdxf (DXF plans), matplotlib/seaborn/plotly (charts), reportlab, fpdf2 and WeasyPrint (PDF), scipy/statsmodels/scikit-learn/sympy, trimesh/numpy-stl (3D), simplekml/gpxpy (maps), ebooklib (EPUB), odfpy (OpenDocument), qrcode/python-barcode, icalendar, fastparquet, pydub/mido (audio and MIDI) and more.
    - Command-line tools: pandoc, Graphviz, librsvg, Ghostscript, sqlite3, jq and 7-Zip, next to LibreOffice, FFmpeg and Tesseract.
  - **One catalog:** `services/sandbox/runner/capabilities.json` lists everything the image ships. The image installs from it, and the agent's prompt and tool descriptions are built from a copy of it, so the agent is never told about a library the image lacks.
  - **The image proves itself:** the build fails unless every library, tool and Node module loads, and one real file of each advertised format is produced and reopened offline as the sandbox user. CI repeats both checks with no network or privileges, and the production publish rebuilds the image whenever that directory changes, with rollback.
  - **Routing:** a request for a format only the sandbox produces («hazme un plano en DXF», «genera un STL», «crea un epub», a KML, QR code, MIDI, .ics or Parquet file) now reaches the document agent. Before, the chat described the file instead of delivering it.
  - **Downloads:** the new file types (DXF, STL, EPUB, ODT/ODS/ODP, KML/GPX, ICS, MIDI, Parquet, SQLite and others) download with their real media type.

- Transcription that does not give up: any audio, any video, blurry text.
  - **Quality loop instead of «first answer wins».** Every segment is scored with signals that compare across engines (hallucination lexicon, prompt echo, repetition loops, characters per voiced second, voiced holes). A doubtful segment gets a second reading and keeps the better one. «Sin voz» needs a second opinion first. Engines only take over a segment when their own reading is clean; confidence scores never decide between two different engines.
  - **Delivered quality report.** Each delivery says «Calidad: alta · cobertura 99 % · motor(es): …», lists the doubtful time windows and offers «dime «revisa del minuto 12 al 14»». The agent can then re-read only that window (`retranscribe_range`), look something up in the transcript (`transcript_lookup`) or name a speaker everywhere (`rename_speaker`).
  - **Video without usable speech still gets text.** Embedded subtitles are read when the audio is silent or undecodable. The text shown on screen (slides, captions burned into the video) is read frame by frame. For links, the platform's subtitles are used, but only after their language, ≥ 90 % coverage and spot checks match. The delivery always says where the text came from.
  - **The right audio track.** Recordings with several tracks use the one in the requested language or the default one, never commentary or audio description. Tracks are never chosen by loudness.
  - **Names and languages from the conversation.** «el profesor se llama Ñahui», «está en inglés» and names in the file name reach the engine as spelling hints and the language, even for recordings already in the queue.
  - **WhatsApp chat exports.** A ZIP's voice notes, videos and images become their own files, each one transcribed or read. ZIP-bomb limits apply.
  - **Short recordings no longer wait behind long ones.** Recordings of 15 minutes or less use their own queue. Dictation, link clips and `transcribe_audio` use an engine slot that queued jobs never take.
  - **Blurry text and photos.**
    - Input normalization: HEIC from iPhone, BMP/ICO/JP2/JXL, every TIFF page, SVG, truncated JPEG/PNG. EXIF and Tesseract OSD fix the orientation.
    - Blurry photos are detected, and large dense pages are read in strips.
    - Tesseract, the local GLM-OCR and the vision models (Gemini → Meta → xAI → OpenRouter → OpenAI, only those with a key) are reconciled: a word the engines disagree on is marked `[¿palabra?]`, an unreadable one `[ilegible]`. Confidence is calibrated instead of a fixed 95.
    - Scanned PDFs get the same ladder per weak page. A bad text layer (stamps, `(cid:`, mojibake) no longer blocks OCR.
    - Tesseract languages load from the image (no CDN) and add Portuguese, French, Italian and German.
  - **Dictation.** Every plan uses the shared ladder with automatic language detection. A plan or quota error is a clear message, never fake success text. Free plans stay on the server unless an operator opts in. The transcript is never logged.
  - **Operations.** `GET /api/admin/transcription-capabilities` (superadmin) and one boot line report what each server can really do. Paid rungs stay opt-in (see `docs/ENV_VARIABLES.md`).
  - **Hardening from a second adversarial review (21 findings and their follow-ups fixed):**
    - Silence is never filled with invented text: an empty first reading over measured silence needs two agreeing alternatives.
    - «revisa el minuto 12» re-reads only that stretch, even for transcripts made before this change. Its result is spliced where neither transcript has a segment crossing the cut, so no word is lost or repeated. A silent or failed stretch leaves the transcript, and the parts later retries reuse, exactly as they were. The stretch's language never becomes the whole file's.
    - «transcribe y dime qué dice en el minuto 30» delivers the full transcript and answers the moment. A translation is never cut to the minute the user asked about.
    - The recording's language is no longer read from «el examen es en inglés», «la transcripción está en inglés…», «speak in English please», a place («Alemania») or how an event went («la reunión de ayer fue en…»).
    - Free dictation tries whisper.cpp before Sira Voz again, with Sira Voz limited to 60 % of the request time.
    - Cloud OCR skips runtimes with no key or no credit before choosing three, keeps OpenAI reachable, and leaves room after GLM-OCR for the cloud.
    - HEIC/BMP/JP2 files are size-checked before an external decoder runs. Text-layer scoring yields to the event loop and is bounded.
    - Mail-merge PDFs keep their exact text; a partial OCR keeps the text layer of every page it did not read.
    - Small PDFs no longer fail in the pdf-parse fallback with «bad XRef entry». pdf.js 1.10 copied a small Buffer into the shared pool and then read it from the wrong offset (under 4 KB on Node 22, under 32 KB on Node 24). The bytes now reach it as a plain `Uint8Array` that starts at offset 0 (`utils/pdf-js-input.js`).
    - A ZIP expansion cut by a restart leaves no orphan files and resumes after boot.

- Professional transcription that copes with 5-hour recordings.
  - **Long recordings no longer hold the chat.** The turn waits at most 4 minutes, then answers «Recibí «clase.mp4» (≈5 h)… te aviso aquí». The durable media job (resumable across deploys) posts the transcript, its files and any requested analysis into the same chat with an in-app and push notification.
  - **Partial results are kept.** A segment no engine can read leaves a marked gap with its times instead of failing the whole file. «reintenta» re-runs only the missing segments without erasing the partial text.
  - **Deliverables:**
    - TXT with a header and `[hh:mm:ss]` paragraphs (speaker labels when the engine provides them);
    - Word for recordings of 10 minutes or more, or on request; PDF on request;
    - SRT/VTT subtitles for videos and long recordings, or on request;
    - time ranges («del minuto 30 al 45», «desde el minuto 30»);
    - full translations («tradúcelo al inglés») that keep the time marks;
    - minutes, chapters and key points analysed over every chunk with time citations.
  - **Engine.** whisper.cpp now decodes with real timestamps; it used to hard-cut every 30 s. Language is detected and locked, file-name terms bias spelling, and audio is cut once per job at silences. A 429 rate limit waits and retries instead of disabling the provider for 30 minutes. Cloud segments run in parallel.
  - **Links.** Video/audio links of 20 minutes to 12 hours go through the same durable queue; they used to be refused above 3 hours.
  - **Uploads.** Multi-GB uploads resume after a network drop or a deploy without resending received parts, upload in parallel, report speed and ETA, and ask before the page is closed. The file chip no longer reports «Listo» for a recording that is still being transcribed.
  - **Composer routing.** «quiero la transcripción de este video», «hazme subtítulos», «resume la clase» and «qué dijo sobre X» now reach the transcription agent. They used to end in video generation, voice mode or «Solo se permiten archivos de imagen».
  - **Hardening from an adversarial review (29 findings fixed):**
    - Handed-off recordings are actually delivered: the hand-off message could be mistaken for the delivered one.
    - Translations use the large output budget and re-split cut parts, instead of stopping at 1000 tokens.
    - «transcribe y tradúcelo» delivers both the transcript and the translation.
    - One whisper.cpp failure degrades only that segment.
    - A language detected on a silent opening is confirmed before it locks the recording.
    - Link clips show recording-clock times everywhere.
    - Transcripts are deleted with their file and with deleted accounts.
    - Ordinary questions or time ranges no longer pull an old recording into the turn.

### Fixed

- Audio the browser extracted keeps the name of what was uploaded everywhere. A translation or analysis of a video's extracted audio said «Clase 3.audio» instead of «Clase 3». A large audio file re-encoded in the browser lost its own name in every deliverable: «Entrevista.audio (transcripción).txt» instead of «Entrevista (transcripción).txt». The chat copy follows: the delivery message and its notification, the progress line, the hand-off, the Stop line and the inline preview say «Clase 3.mp4», and «revisa el minuto 12 de Clase 3» finds that recording instead of asking which one.
- Extracting the audio of a recording with no duration in its metadata (a browser screen recording, a cut-off OBS file) no longer reads the file twice, and the chip shows progress while it runs. ✕ during that extraction now stops it at once.
- Installing a sandbox package that is not approved, not found, or blocked by
  the network now reports that reason. On a loaded host it could be reported
  as «extract_failed» instead. A failed install sends no archive and `tar`
  fails on the empty input. If `tar` closed before the installer, the installer
  was killed as if extraction had failed. Now it is only killed while it is
  still streaming.
- Cancelled responses distinguish a user Stop from a provider abort or an
  expired deadline, preserve partial text, and retain HTTP errors already
  received without issuing another request after cancellation.
- Inactivity reports separate idle time from total turn duration. Final server
  outcomes reconcile provisional incident details without deleting the original
  report; completed replies clear recovered attempt errors and keep incident
  records isolated by user and turn.
- The first message of a new chat is answered when it already carries its
  material. «Traduce al inglés: Hola», «corrige: yo a ido al colegio», text
  pasted on the next line or before the order, «resume la revolución
  francesa», «compara Python y JavaScript», «convierte 25 °C a fahrenheit»,
  «haz un gráfico de la inflación», «dibuja un gato», «¿cómo eliminar mi
  cuenta?» or «¿puedes hacer gráficos?» used to get «¿Qué quieres que…? No veo
  un archivo adjunto ni un texto en este chat.» without calling the model. The
  question remains when the object is missing or is material nobody gave
  («tradúcelo», «resume el documento», «mejora mi CV», «corrige mi ensayo:
  tiene errores»). Mid-chat, text pasted after «:» or between quotes is
  translated or corrected instead of the previous answer and is never routed
  to a file editor; scopes, instructions and edits of a generated file keep
  their target. How-to questions are no longer read as edits. Polite orders
  («¿Puedes hacer diapositivas sobre la célula?», «¿puedes buscar vuelos…?»),
  a question followed by an order, how-to questions about the generated file,
  the answer or a pasted link, and «dibuja» over data keep their order.
  Generic documents («el informe de ventas»), the user's own figures («analiza
  mis ventas») and short notes after «:» or Enter still ask or redo the answer.
- Eight robustness fixes from the 2026-10-08 audit. App tools (GitHub /
  LinkedIn / X) and the AI endpoint of generated apps now give up after 30 s
  instead of holding a request for up to 5 minutes. A provider body that stalls
  after the headers is a timeout, never an empty success, and a cut stream is
  never marked as finished. A chat turn no longer re-reads the user's rated
  answers on every message, and hydrating them no longer writes them back or
  embeds them one by one. The daily backfill and a re-thumb after a restart
  update the stored preference row instead of adding a duplicate. A chat with
  many incomplete attachment snapshots loads them in one owner-scoped query.
  Reconnecting to a streamed answer resumes from the last chunk the browser
  received; it used to skip the chunks a dropped connection lost. The per-chunk
  disk write and the cursor map that never shrank are gone. Thesis sessions
  expire and no longer print every session id in the logs. Parallel or
  retried chunk uploads for one file no longer lose chunks or race a doubled
  «complete». Admin model responses never echo a stored per-model API key.
- Admin → Logs shows a throttled `[slow-query] Model.action Nms` WARN line for
  Prisma operations slower than `SIRAGPT_SLOW_QUERY_MS` (500 ms), with the
  calling file and line but never arguments, SQL or error text.

### Added

- The document agent can now install APPROVED Python packages into its own
  sandbox when an import fails (`install_sandbox_package`): a throw-away
  installer container fetches binary wheels from the package index, every
  resolved wheel is checked against the operator allowlist, and the tree is
  streamed into the conversation workspace while the execution sandbox keeps
  its network off. Packages outside the list are never installed; they are
  recorded as capability gaps (Admin → Logs → Auditoría, `GET
  /api/admin/capabilities`) so the administrator can extend the list.
  `SIRAGPT_SANDBOX_PIP*` tune it; the sandbox microservice gained
  `POST /v1/sessions/:id/install`.
- Reference-guided image editing preserves the selected image and up to eight
  ordered references. Video requests validate owned reference pixels and the
  selected model's capacity before generation, without silently dropping images.
- The document agent converts DOCX/PDF and MP3/MP4 in both directions using the
  isolated sandbox. Originals remain intact; audio/video outputs are fully
  decoded before delivery. PDF-to-Word reconstruction reports layout and OCR
  limitations, and audio-to-video uses a disclosed static background.
- Retrieved web sources remain readable from the task workspace beyond the
  prompt preview and after context compaction. Missing dependency errors guide
  the agent toward installed equivalents while preserving the original failure.

### Security

- `/uploads` refuses every path inside a dot-directory (transcript sidecars, delivery records, checkpoints). Static serving would otherwise return them, and only the owner check kept them private.
- GPT knowledge and icon uploads keep the document size cap; the 10 GB ceiling applies to chat recordings only.
- `host_bash` no longer offers `npx`, `npm exec|x|create`, `npm init
  <initializer>`, registry/config mutations or global installs; `npm install`
  and `pip3 install` accept registry package names only (no URLs, git/file
  specs, paths, requirement files, alternate indexes or `--target`). Every
  execution and refusal is recorded in the audit log, and «Permitir siempre
  en este chat» never applies to tools that acquire capability (`host_bash`,
  `clone_project`, `install_skill`, `save_skill`, `install_sandbox_package`).
- The `host_bash` guard runs only exact npm/pip subcommands (npm accepts
  aliases and abbreviations such as `npm exe`), refuses options placed before
  the subcommand, sees every `python3 … -m pip` spelling, refuses
  archive-looking names (installed as LOCAL files by npm and pip) and refuses
  npm installs in a project whose `.npmrc` redirects the registry or carries
  credentials; `host_file` no longer writes package-manager config files.
- The sandbox package installer validates wheels in an isolated interpreter
  (a wheel's `.pth` cannot forge the verdict), freezes the image's own
  libraries as constraints, publishes the tree atomically with hard links,
  stops at once when the extractor dies, applies the sandbox seccomp profile,
  and never uses the host network; on the sandbox microservice the operator's
  `SANDBOX_PIP_NETWORK` wins over the client.

### Fixed

- A coding task waiting on «Conectar GitHub» no longer resumes as a plain chat
  when the page was reloaded: the continuation now waits until the chat's
  coding-workspace lookup has answered (with an 8 s ceiling), so it resumes
  inside its workspace. This race also made the critical e2e gate flaky.
- Two pictures in one turn: the canvas and the material are chosen from the
  file names («logo.png» vs «foto.jpg»), the pixels (a small transparent PNG
  is a logo) and the request («ponle este logo a la foto» places the logo;
  «cambia el color del logo» edits it), never from the upload order, in the
  chat loop and in the image composer. Two ordinary photos, a composition
  («combina estas dos fotos»), an explicit order («la primera imagen») or a
  pinned canvas keep the user's order. The editor is told which input is the
  canvas and which is material only when the roles are certain; «ponle este
  logo a la foto» with two uploads names the other upload, not the chat's
  previous image («en la misma esquina» never did). IMAGE catalog rows carry
  `capabilities.imageEdit` in the picker and in Admin → Modelos, computed
  the way the composer decides, so generation-only rows (DALL-E, Imagen, the
  legacy seeds, Flux / Recraft / Ideogram via OpenRouter, Grok) are visible
  as «no edita». The composer now runs a catalog slug
  («google/gemini-3.1-flash-image-preview», «openai/gpt-5.4-image-2») on
  OpenRouter instead of the direct Google / OpenAI image APIs, which never
  knew the slug, so the default OpenRouter image model can edit again.
- Image edits keep their context. A follow-up on the chat's last image
  («cambia el color del logo», «ponle un sombrero al gato», «ahora en azul»)
  edits that image instead of generating an unrelated one, and a creation
  request that leans on an attached picture («genera una imagen como esta»,
  «crea un banner con este logo») reaches the model as pixels through
  `edit_image` instead of the text-only generator. One classifier now drives
  the composer route and the chat loop; the Office document runner no longer
  claims image turns; «ponle este logo a la imagen anterior» keeps the previous
  image as the canvas; an uploaded photo keeps its own frame (the OpenAI editor
  sends `size: 'auto'`); a model that cannot edit refuses honestly, naming the
  model by its display name, and the turn never falls back to a brand-new
  generation. Documents built with a picture («crea una ppt con esta imagen de
  fondo», «ponle el logo a la portada» with a deck in the chat) stay with the
  document runner; text about a picture («genera una descripción de esta
  imagen») stays on the vision stream; a viewer-chosen canvas is never demoted
  by «la imagen anterior»; «la misma imagen pero de noche», «now in blue» and
  «crea una versión anime de esta foto» edit the chat's picture; «crea un banner
  con este logo» frames the result as a banner (16:9).

### Security

- Dependency patch for the advisories that turned the production audits red
  on 2026-10-06: `sharp` 0.35.4 → 0.35.5 (root + backend, librsvg
  CVE-2026-96889), `@capacitor/android|core|ios|cli` 8.3.1 → 8.5.2 (remote
  content at the app origin via the internal HTTP proxy path),
  `source-map-js` 1.2.1 → 1.2.2, and in the backend
  `@modelcontextprotocol/sdk` 1.30.0 → 1.32.1 (OAuth client credentials
  sent to a server-chosen authorization server), `simple-git` 3.36 → 4.0.2
  (`@simple-git/argv-parser` unsafe-editor detection; the import moves to the
  named `simpleGit` export and `GIT_TERMINAL_PROMPT` is allowlisted for v4's
  environment guard), `compression` 1.8.1 → 1.8.2 and `proxy-addr` 2.0.7 →
  2.0.8. `THIRD_PARTY_LICENSES.md` updated for the new versions.
- Ten high-impact fixes across backend and frontend (2026-10-08), security
  part: `/api/link-preview` now blocks the hex IPv4-mapped literals WHATWG
  URL produces (`[::ffff:127.0.0.1]` → `::ffff:7f00:1`), NAT64 `64:ff9b::`,
  CGNAT 100.64/10 (Alibaba metadata), Azure WireServer and the
  benchmarking/TEST-NET ranges, and re-resolves the final host of a redirect
  through DNS (a public-looking target resolving to 10.x used to render);
  `/api/public/share/*` honours soft delete (a deleted chat stayed readable
  through its share link until the 30-day purge); `PUT /api/users/profile`
  refuses to change the account email (it re-bound Google sign-in and
  password reset with no verification); `POST /api/telemetry/error` is
  rate-limited per user/IP (`SIRAGPT_TELEMETRY_RATE_LIMIT_PER_MIN`, 20) and
  `SlidingWindowRateLimiter` honours the `max` option apps-ai/apps-kv were
  passing (they ran with the 60/min default); GPT knowledge-base text is no
  longer shipped to every chat member through `GET /api/chats/:id`.

### Changed

- Performance (same 2026-10-08 batch): the static model catalog pass is
  memoised for 10 min on read paths (`GET /api/admin/models` took 6.5 s
  re-running ~280 UPDATEs; the IMAGE/VIDEO pickers and every video
  generation did the same), `GET /api/chats` omits server-only Text/Json
  columns, narrows the preview message and reads the agent-task index once
  per page instead of once per chat, `GET /api/chats/:id` omits
  `reasoningDetails` at the query; in the browser one poll loop per file id is
  shared by every chip showing it (terminal answers reused for 10 min, loop
  paused while the tab is hidden), the ApiClient opts out of the transport's
  duplicate 429/5xx refetch, and the long-chat dedupe memoises the
  «answered assistant turn» verdict per row instead of re-parsing every
  agent-task envelope per frame.

### Fixed

- Reliability (same 2026-10-08 batch): six routes piped upstream/file
  streams to the response without an `error` listener, so one reset body
  (`Readable.fromWeb(body).pipe(res)`, `createReadStream().pipe(res)`) became
  an `uncaughtException` and `process.exit(1)` — all go through
  `pipeStreamToResponse` now; `react-agent` required a nonexistent
  `../codex/model-telemetry` path (its LLM telemetry silently never
  recorded); the request logger is mounted before the rate limiters (a 429
  storm left no lines in Admin → Logs), a client that closes mid-response is
  logged `aborted: true` («· cliente cerró» in Admin → Logs), and
  `unhandledRejection` names the root cause through the `cause` chain
  (`describeErrorChain`) instead of `[object Object]`; the frontend
  `ApiClient` no longer throws at module load when `localStorage` is blocked
  (Safari private mode, embedded webviews), and the transport honours
  `Retry-After` on 503 and never refetches an aborted request.
- Production log 2026-10-07 (15:10 → 18:45 UTC). The one-minute media
  recovery sweep (`media-transcription-queue.reconcilePendingMedia`) loaded
  full `File` rows — any type, with `extractedText` — for every upload stuck
  in a pending stage and only then asked `isMediaFile`; a backlog of stuck
  documents made that one query a ~2 s stall for the whole backend once a
  minute, visible as 2 s `304` polls of `/api/agent-computer/activity`,
  `/login-handoff` and `/api/credits/me` ending at :50 every minute. The sweep
  now asks PostgreSQL for media rows only (`audio/*`, `video/*`, generic
  containers), selects narrow columns, is bounded per pass (500 rows,
  `SIRAGPT_MEDIA_RECONCILE_MAX_ROWS`) and continues from its cursor on the
  next pass; cadence via `SIRAGPT_MEDIA_RECONCILE_INTERVAL_MS`.
- Integrated browser: «google» typed in the address bar became
  `https://google/` → `ERR_NAME_NOT_RESOLVED` → a `502 navigate_failed`
  ERROR for a typo. Plain words and free text are now a web search
  (`SIRAGPT_COMPUTER_SEARCH_URL`, default Google) on both the backend gate
  and its frontend twin; `localhost:3000` / `intranet:8080` are addresses, not
  schemes. Navigation failures are classified: unresolvable or invalid
  address → `422 navigate_host_unresolved` / `navigate_url_invalid` with a
  message that names the host; site refusing/resetting → `502
  navigate_site_unreachable`; bad certificate → `502 navigate_tls_failed`;
  slow site → `504 navigate_timeout`. Unknown causes keep `navigate_failed`.
- Log noise: `stripe_webhook_recovery_completed` with all-zero counters is a
  debug heartbeat (216 identical INFO lines in 3.5 h); routine goal retention
  deletes (`goal_cleanup_*_completed`) are INFO instead of WARN; the Google
  OAuth callback no longer prints debug lines to stdout.
- `/admin` error boundary: a tab running the previous deployment showed «No
  se pudo cargar el admin · Reintentar» for a ChunkLoadError that `reset()`
  can never fix. Both route boundaries now share `lib/client-bundle-recovery`
  (one hard reload per build + error, 10-minute cooldown so a broken build
  never loops), the admin boundary reports render errors to telemetry, and
  its card explains the new version with a «Recargar» action.

- Refresh the visible cloud app after verified same-URL edits, preserve execution outcomes throughout bounded answer verification, and retain the selected model and existing review limits.

- Preserve the Linux file-lock conflict result when a rejected concurrent save also closes its input pipe; never overwrite the winning revision.

- Complete bounded Grok coding responses before dispatching mutations, retain compressed conversation memory, and open only the owned, ready cloud app in the existing preview pane. Closing the pane preserves the server; failed runs retain their real outcome.

- Preserve the coding agent's real progress when execution degrades, and allow token-authorized cloud preview modules from opaque sandboxed frames without granting access to the parent application's session.

- Production backend boot no longer `require()`s
  `backend/tests/fixtures/document-rlcd-eval.json` at import time of
  `rlcd/eval-harness.js` (that path is dockerignored; Lenovo publish of
  `a5c3b55f` crashed and rolled back). The fixture loads lazily inside
  `runEval` / `runDocumentEval` and skips when missing.

### Added

- Official brand mark (2026-10-09): the eight-arm Sira mark — a solid centre
  with eight straight arms ending in dots, one ink — replaces the atom
  everywhere in the app (sidebar lockup and rail, BrandLogo, auth pages, PWA
  prompt), the favicon, the PWA/apple icons and the maskable icon. The
  «Pensando» glyph is the same mark in motion: the arms open and close in a
  continuous 1.5 s cycle (the delivered canvas ran at 2 s; four staggered ranks, quintic easing, dots
  bloom after clearing the centre, breathing centre), driven by the pure
  `lib/brand/sira-motion.ts` model and SVG attributes (no SMIL, no canvas);
  idle and reduced-motion render the static logo. `npm run brand:assets`
  (`scripts/generate-brand-assets.cjs`, committed) renders every raster from
  that model: favicon/PWA icons, the Open Graph and Twitter cards, the
  Capacitor Android launcher + splash PNGs, the iOS AppIcon + splash, the
  Electron desktop `icon.png/.icns/.ico` + Windows appx tiles and the browser
  extension icons — all of which still carried the clover, the knot or the
  Capacitor default. The 14 store-listing screenshots under
  `docs/store-submission/assets` were regenerated with the new mark too.

- Automations the chat agent creates for the user, delivered back into the
  same chat when they fire (2026-10-09, native rewrite of the OpenClaw MIT
  cron/heartbeat ideas): one-shot reminders («recuérdame en 20 minutos…»),
  recurring jobs («cada lunes a las 9…»), short loops («cada 10 minutos
  revisa…») and a per-user heartbeat with active hours. Natural ES/EN
  schedule parser in the user's time zone (the composer now sends
  `timeZone`), `automations` harness tool, `/api/automations` routes, and
  the Cowork scheduler worker runs them: `NO_REPLY` quiet runs, one-shot
  rows deleted after success, failure backoff (30 s → 60 min) with
  auto-pause after 10 failures and one notification. No schema migration:
  the origin is encoded in `ScheduledAgentTask.createdFrom`.
- Skills marketplace: `install_skill` / `search_skills_marketplace` harness
  tools, `POST /api/skills/import` and `GET /api/skills/marketplace/search`
  install Agent Skills by reference from ClawHub (security verdict checked
  first; blocked skills refused), GitHub (`owner/repo[/path][@ref]`) or a
  SKILL.md / .zip URL, with the `web_fetch` SSRF posture (public hosts
  only, DNS re-validated per hop, byte caps, in-memory unzip) and
  provenance recorded in the user's skills state.

- Presentations requested in the chat get a consultant-grade design on the
  default path (AgentRunner `create_presentation`): agenda, comparison
  columns, process timelines, styled tables, quotes, numbered section
  dividers, closing slides with call-to-action lines, speaker notes and
  shrink-to-fit text; the tool result carries `designWarnings` (dense slides,
  long titles, missing notes, no closing) the model must fix before
  delivering. «haz / genérame / elabora / prepara / quiero una
  presentación…» now claim the same engine as «crea / hazme», so one request
  no longer yields two different designs. Follow-ups keep the design: the new
  `add_slide` tool inserts a themed slide into an existing SiraGPT deck
  (renumbered footers, notes, `<stem>-v2.pptx`), a whole-deck color («ahora en
  azul», «ponlas todas rosadas») restyles the design with that color locked
  instead of repainting backgrounds over every text run, and «agrega una
  lámina de gracias» appends the themed closing slide. «Presentación
  ejecutiva / para el directorio» picks the boardroom theme.

- Start coding from a normal chat message: named cloud project folders, an optional code button in the chat header, owner-scoped project preparation after quota/provider preflight, and repository import locking. Preserve the same project across edits and reconnects; see `docs/coding/chat-native-status.md` for validation and remaining capability limits.

- RLCD document analysis phase 3: retrieval-score + page-citation
  evidence, warmer Spanish defer (ask for section/page, candidate pages
  from RAG), expanded offline eval harness
  (`backend/tests/fixtures/document-rlcd-eval.json`), and a
  recommended defer threshold on `/api/rlcd` → `documents` (applied
  only if `SIRAGPT_RLCD_AUTO_THRESHOLD` is on). Code default for
  `SIRAGPT_RLCD_DOCUMENTS` stays off. See
  `docs/rlhf-rlcd-documents.md`.
- RLCD document analysis phase 2: evidence-aware confidence (extract /
  RAG coverage + citations), per-claim supported vs inferred labels,
  weighted regenerate outcomes, contrastive `format=rlcd` export, and
  richer ECE/Brier admin stats. Still flag-gated
  (`SIRAGPT_RLCD_DOCUMENTS` default off). Does not change the #722
  ledger (`SIRAGPT_RLCD_ENABLED`). See `docs/rlhf-rlcd-documents.md`.
- RLCD for document analysis (Reinforcement Learning for Calibrated
  Decisions — not ICLR contrastive distillation): flag-gated confidence
  metadata, defer/abstain, and Brier/ECE from thumbs
  (`SIRAGPT_RLCD_DOCUMENTS` default off). Coexists with the #722
  decision ledger (`SIRAGPT_RLCD_ENABLED` default on). See
  `docs/rlhf-rlcd-documents.md` and `docs/rlcd.md`.
- RLHF phase 3: backfill of historical thumbs, daily RM train cron, and
  `/admin/rlhf` dashboard (prep jobs remain `#713`). Best-of-N stays off.

### Fixed

- `/agentes` «dame la web en local» + a github.com URL now clones into the
  **server** chat workspace and starts `project_preview_*` (preview URL).
  It no longer tells the user to clone on their phone or claims it cannot
  open port 5000. Document RLCD (`SIRAGPT_RLCD_DOCUMENTS`) confidence
  trailers / «Nivel de confianza» apply only to document-analysis turns.
- `/agentes` «Conexión no disponible» as the entire assistant bubble after
  a long think is no longer used for provider timeout, abort, GitHub OAuth
  miss, sandbox jail, or tool failure. Those map to `E_TIMEOUT` /
  `E_PROVIDER` / `E_GITHUB_CONNECT` / `E_SANDBOX` with Spanish retry or
  `/conexiones` copy. Clone+run of a public/owned GitHub URL now takes the
  CONSTRUIR `github_open_repo` pre-loop (#681) instead of falling through
  to a second generate that looked like a dead connection.
- `/agentes` website/app asks (“créame una web de ventas” and Spanish
  variants) stay on the code plane (`webdev` / HTML-JS artifacts). They
  no longer remap `.html` contracts into Document Sandbox Word. True
  Word/PDF asks are unchanged. See `docs/software-vs-document-routing.md`.
- Coding V2 session admission and terminal access now require the owning
  authenticated user. WebSocket sessions use the persisted-session validator.
  DEV executors remain unavailable in production, missing execution is an
  explicit error, and concurrent admissions and requested resources are bounded.
  This does not certify the unfinished sandbox/preview as production-ready.

### Added

- RLHF phase 2: collected thumbs steer the next chat/agent turn with a
  compact Spanish few-shot block (`SIRAGPT_RLHF_STEERING`, default on,
  fail-open, size-capped). Best-of-N stays behind
  `SIRAGPT_RLHF_BEST_OF_N` (off). Ops counters on `/api/rlhf/stats` and
  `/metrics`. Thumbs-down also feeds `routing-feedback`. See
  `docs/rlhf-phase2-steering.md`.
- CONSTRUIR GitHub PR slice (flag `AGENTES_CODING_V2` stays OFF): from
  `/agentes`, connect GitHub at `/conexiones`, open a repo the user can
  access into an isolated jailed workspace, list/read/write/exec, then
  open a Pull Request with the user's OAuth token. Tools:
  `github_open_repo`, `github_repo_*`, `github_open_pull_request`.
  Injectable GitHub + sandbox in CI. See `docs/construir-github-pr.md`.
- Phase 4f of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  API-only CI smoke that drives the coding harness through a tiny
  todo-app fixture in the memory sandbox. Injectable `llmTurn` writes
  `package.json` + `src/app.js`; asserts files and `status: done`.
  Optional HITL `allow_once` on `exec`. Offline only — no real model,
  no Docker, no Daytona, no OpenRouter. Flag stays off in production.
  See `docs/agentes-coding-todo-smoke.md`.
- Phase 4e of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  durable coding-sandbox workspace files for the docker driver (and
  optional `volume`/`disk` DEV path). `/workspace` is a host bind-mount
  under `AGENTES_CODING_SANDBOX_DATA_DIR` keyed by session id. Path
  jail intact. `createSession` / `getSession` / `recreateSession`
  reattach after process restart; `destroy` removes the volume.
  Memory driver stays ephemeral (CI default, no Docker). Injectable
  `fs` + `docker`. Volume byte/file caps are stubs. API-only —
  UI-lock unchanged; xterm pane still needs a Luis exception. See
  `docs/agentes-coding-sandbox.md`.
- Phase 4d of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  production-shaped completion adapter for the coding harness
  (`backend/src/services/agentes-coding/harness/llm.js`). Same
  `llmTurn` contract. Injectable fakes still win in tests (no
  network). Flag on + no inject → existing native catalog client.
  Body `modelAlias` (`Sira Rápido` / `Sira Pro`); unknown aliases
  → `E_PARAMS`. Spanish `E_PROVIDER` / `E_TIMEOUT`; no keys or raw
  upstream bodies in API JSON. See `docs/agentes-coding-harness.md`.
- Phase 4c of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  optional durable harness jobs so HITL pauses and long tool loops
  survive process restart. Injectable memory queue/store (CI default);
  Redis snapshot + in-repo BullMQ when the flag is on and `REDIS_URL`
  is present. Same `/harness*` HTTP API. Worker no-ops when the flag
  is off (Lenovo-safe). Spanish `E_HARNESS_QUEUE`. No Prisma table,
  no new npm dep, no `/agentes` chrome. See
  `docs/agentes-coding-jobs.md`.
- Phase 4b of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  HITL permission gates on the coding harness (Cline-pattern
  ask / once / always / reject). Privileged tools (`exec`, or
  `writeFile` outside a documented safe-path allowlist) pause the
  run as `awaiting_permission`. `GET|POST
  /api/agentes-coding/sessions/:id/harness/:runId/permissions*`.
  Injectable policy; session-scoped `allow_always`; reject →
  `cancelled` + `E_PERMISSION_DENIED`. API-only — UI-lock unchanged.
  Pattern fusion only (no Cline dump, no `/agentes` chrome). Flag
  stays off in production. See `docs/agentes-coding-permissions.md`.
- Phase 4a of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  TypeScript/Node harness inside a coding-sandbox session
  (`POST|GET /api/agentes-coding/sessions/:id/harness*`). Bounded
  plan → tool → result loop over `readFile`/`writeFile`/`exec`/
  `listFiles` only. Injectable LLM + sandbox driver; in-process step
  store; step/token/time caps; Spanish errors (`E_HARNESS_*`,
  `E_QUOTA`, `E_TIMEOUT`, `E_CANCELLED`). API-only — UI-lock
  unchanged. Pattern fusion (OpenHands SDK MIT + SiraCode /
  agent-harness contracts); no vendor dump, no `/code`, flag stays
  off in production. See `docs/agentes-coding-harness.md`.
- Phase 3g of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  jailed session export (zip / tar.gz, size caps, artifact metadata)
  and a Coolify/Dokploy deploy stub (`POST|GET
  /api/agentes-coding/sessions/:id/export`, `…/deploy`). Injectable
  HTTP client only; deny unless `AGENTES_CODING_DEPLOY_BASE_URLS`.
  Spanish errors (`E_EXPORT_*`, `E_DEPLOY_*`). API-only — UI-lock
  unchanged. No Daytona, no `/code`, flag stays off in production. See
  `docs/agentes-coding-export-deploy.md`.
- Phase 3f of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  per-session git init / status / diff / commit-checkpoint inside the
  jailed workspace (`POST|GET /api/agentes-coding/sessions/:id/git/*`).
  Injectable argv-only runner (simple-git pattern) plus an in-process
  store (isomorphic-git pattern). Spanish errors (`E_GIT_FAILED`,
  `E_CHECKPOINT_NOT_FOUND`). API-only — UI-lock unchanged. No npm dep,
  no Daytona, no `/code`, flag stays off in production. See
  `docs/agentes-coding-git.md`.
- Phase 3e of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  sandbox `exposePort` publishes a signed ephemeral preview URL plus
  localhost-mapped port metadata for memory/docker DEV drivers
  (`POST /api/agentes-coding/sessions/:id/preview`, `GET …/ports`,
  `GET …/preview/:token`). Deny-by-default without a port allowlist
  or network hook. Spanish errors (`E_PORT_DENIED`, `E_PREVIEW_EXPIRED`,
  `E_FLAG_OFF`, …). Injectable networking — no real bind in CI. API-only
  (UI-lock). No Daytona, no `/code`, flag stays off in production. See
  `docs/agentes-coding-preview.md`.
- Phase 3d of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  session terminal channel (PTY stub) over SSE+POST and an injectable
  WebSocket attach (`/api/agentes-coding/sessions/:id/terminal*`,
  `/api/agentes-coding/terminal?channelId=`). Path-jailed `cwd`,
  Spanish errors, memory/SSE/WS transports. API-only — UI-lock keeps
  the Phase 3a HTTP exec stub; no `@xterm/xterm` npm. Flag stays off
  in production. See `docs/agentes-coding-terminal.md`.
- Phase 1 of Coding Agents (`AGENTES_CODING_V2`): OSS catalog (Tier S
  from a 176-repo pass: OpenSandbox, E2B, gVisor, Firecracker, Aider,
  OpenHands, Cline HITL-only, SWE-agent/SWE-bench, mem0, xterm.js,
  Playwright MCP, Goose) plus `/agentes` architecture, license gate,
  and an off-by-default flag helper (`GET /api/agentes-coding/health`).
  Default `/agentes` UX is unchanged. No monorepo dump.
- Phase 2a of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  internal `coding-sandbox` session adapter (`createSession` / `exec` /
  `readFile` / `writeFile` / `listFiles` / `exposePort` / `destroy`)
  with a memory driver and a Docker-compose DEV driver (injectable
  stubs, deny-by-default network, CPU/RAM limit flags). Spanish
  errors. `GET /api/agentes-coding/health` stays `{ ok, enabled }`.
  No Monaco, no `/code`, no Daytona, flag stays off in production.
  See `docs/agentes-coding-sandbox.md`.
- Phase 3c of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  ast-grep-pattern structural edit inside a coding-sandbox session
  (`POST /sessions/:id/struct-edit` preview + `/struct-edit/apply`
  via `writeFile` after path-escape checks). Thin Node wrapper with
  injectable `sg` exec — no ast-grep monorepo dump, no `--update-all`,
  no `/code`, no new IDE chrome (API-only), flag stays off in
  production. See `docs/agentes-coding-struct-edit.md`.
- Phase 3b of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  Aider-pattern `repo-map` ranked file/symbol hints
  (`name` + `path` + `score`) from a session workspace without loading
  whole files (8 KiB headers, PageRank-lite + path heuristics).
  `GET|POST /api/agentes-coding/sessions/:id/map` is 404 when the flag
  is off. Optional **Mapa** hook on the Phase 3a file tree. Spanish
  errors. No Aider dump, no tree-sitter vendor, no `/code`, flag stays
  off in production. See `docs/agentes-coding-repomap.md`.
- Phase 3a of Coding Agents (`AGENTES_CODING_V2`, default OFF):
  flag-gated IDE shell on `/agentes` (file tree, Monaco editor, diff
  pane, WebSocket-ready terminal stub) wired to
  `createSession` / `listFiles` / `readFile` / `writeFile`. The client
  mounts chrome only when `GET /api/agentes-coding/health` reports
  `enabled:true`. No `/code` revival, no xterm npm dep, flag stays
  off in production. See `docs/agentes-coding-ide.md`.


- SiraCode native `multiedit` applies a jailed batch of unique
  `old_str` → `new_str` replacements atomically (nothing is written
  if one edit misses). Commits use the #629 conditional mutation
  guards (`readFileForMutation` / `writeFileIfUnchanged`) so a
  concurrent edit is `file_changed`, not a silent overwrite.
  Planificar stays read-only; Construir goes through composer /
  permission-resume. Spanish errors. Not a dump of
  anomalyco/opencode `edit.ts`.
- SiraCode `task` is a subagent spawn stub: it queues a child job
  via the existing agent-task APIs (`enqueueAgentTask` /
  `createTaskRecord`). Planificar may only spawn read-only children
  (`general` / `planificar`). No LLM loop in the stub. Not a dump
  of `task.ts`.

- SiraCode `diagnostics` summarizes workspace LSP/syntax issues with
  the OpenCode report contract (`ERROR [line:col]`,
  `<diagnostics file="…">` blocks, per-file cap). Optional injectable
  runner (tests / later LSP hosts); default in-process JSON+JS syntax
  pass. Workspace-jailed, Spanish errors. Planificar and Construir
  can read it. Native CommonJS — not a dump of
  `vendor/opencode/src/lsp/diagnostic.ts`. No OpenRouter.

- SiraCode jailed `read` / `write` / `edit` now match the OpenCode
  file-tool contract (1-indexed offset, unique `old_str`, size caps,
  binary reject, symlink-aware path jail, Spanish errors). Planificar
  stays read-only; Construir writes go through permission-resume when
  the composer asks. Native CommonJS — not a dump of `read.ts` /
  `write.ts` / `edit.ts`. No OpenRouter.

- SiraCode grep/glob now walk the session workspace jail with the
  OpenCode search contract (`pattern`, `path`, `include`, `limit`),
  size/timeout caps, Spanish errors, and blocked path escape. Native
  CommonJS walker — no ripgrep binary, no Effect LocationSearch, no
  vendor dump. Available in Planificar (read-only) and Construir.

- Hermes fusion: session memory compaction folds older MEMORY log
  entries into a compact note when the store hits its cap, keeps USER
  profile facts intact, and ranks retrieval as profile > recent log >
  compacted notes. Summarizer is injectable (default is local, no
  OpenRouter). Failures return Spanish `E_PARAMS` / `E_QUOTA` / `E_CONTENT`.
  Native rewrite of the Hermes MEMORY/USER bounded-store idea; no
  upstream Python dump.

- Hermes fusion: memory writes now fail closed on a per-fact size cap
  (2000 chars) and a per-user write rate-limit, with Spanish `E_PARAMS`
  / `E_QUOTA` errors. Native rewrite of the Hermes MEMORY.md / USER.md
  character-limit contract; chat-side fact extractors keep size-only
  (no rate starve). No upstream Python.

- `/agentes` task cancel is idempotent after an SSE drop: a reconnect
  mid-run (or a second Stop) returns `already` + `E_CANCELLED` and does
  not abort twice or append another cancel event. Completed/error
  snapshots keep their real status. Native rewrite of OpenClaw
  already-aborted / idempotent run-handle clear; no vendored runtime.

- SiraCode exposes `GET /api/opencode/session/:id/summary` so `/agentes`
  can reconnect with a bounded transcript snapshot (`lastEventId`,
  Spanish `lastStage`, redacted message previews, tool count) instead
  of replaying the full SSE log. Inspired by OpenCode `SessionSummary`;
  independent local rewrite, no Effect runtime and no git-diff spill.

- SiraCode truncates bulky tool results (líneas + bytes) and compacts
  older tool messages in long turns, with a single Spanish stage
  `Compactando contexto`. Inspired by OpenCode `Truncate.output` and
  `SessionCompaction.prune`; independent local rewrite, no LLM spill
  file and no Effect runtime.

- Hermes fusion: optional-skill previews are sandboxed as data
  (`<<<SKILL_REFERENCE>>>`) and each `runSkill` emits a content-free
  `skill_run` audit line (id / ok / duration / errorCode only — no args,
  result, or prompt). Native rewrite of Hermes skill-load +
  scan-before-inject; no upstream Python.

- SiraCode sessions now take a title from the first real user message
  (`Nueva sesión` until then). Trivial greetings do not lock the label;
  a caller-supplied title is kept. Inspired by OpenCode
  `SessionPrompt.ensureTitle`; independent local rewrite, no LLM.

- SiraCode `applyUnique` keeps `$&` / `$$` / `` $` `` / `$'` literal and
  rejects overlapping hunks (`aaa` + `aa`) instead of a partial replace.

- SiraCode permission resume: allowing an `ask` tool (Planificar bash or
  composer Protegido writes) now runs it in the session workspace instead
  of only recording the decision. `always` remembers the grant for the
  rest of the session; `deny` stays closed. Reconnect can `GET` the
  session to see pending cards. Inspired by OpenCode once/always/reject;
  independent rewrite, no vendor tree.

- SiraCode plan→act handoff: switching Planificar → Construir keeps the
  approved plan on the session, emits the existing `Plan listo` stage, and
  injects it into the next Construir turn so the loop executes instead of
  re-planning. Hitting the step budget now stops as `Presupuesto agotado`
  (not a silent `Listo`). One retry on transient LLM errors. Inspired by
  OpenCode session reminders; independent rewrite, no vendor tree.

### Fixed

- Scheduled-agent overlap coordination recovers after transient Redis failures
  without replacing a still-running local holder or leaking new clients.
  Failed distributed renewal no longer reports a successful local renewal;
  same-key acquisitions are reserved while in flight. No agent turn replay.

- SiraCode text edits and patch updates compare the complete original bytes
  before committing, so cooperating edits cannot silently lose each other's
  changes. Patch Add is exclusive; Move refuses an existing destination.
  Oversized/invalid UTF-8 inputs and unsupported mutation targets fail closed,
  and edit replacement markers remain literal. Native OpenCode-inspired port;
  no upstream runtime, new provider or production configuration changes.

- `/agentes` task failures no longer collapse 503, cancel and timeout
  into one generic banner. `presentTaskError` maps classified reasons to
  AGENTS.md §16 codes (`E_PROVIDER` / `E_CANCELLED` / `E_TIMEOUT`) and
  distinct Spanish labels on the terminal SSE event. Native rewrite of
  OpenClaw's `errorKind` → `stopReason` contract; no vendored runtime.

- Sira Voz `POST /voices/clone` deletes the multer temp sample before
  flushing 201 so a loaded CI shard cannot observe the file after the
  response (race between `res.json` and `finally`).

- Hermes runtime endpoints require canonical authentication. Scheduled jobs,
  CLI cron queries and cron tools use only the authenticated owner; absent and
  foreign jobs are indistinguishable, and missing identity cannot inherit a
  stored job's privileges. Static capability maps remain public.

- Scheduled agent jobs no longer report success for incomplete, cancelled or
  failed runs, including a successful synthesis with failed plan steps. Whole
  agent turns are invoked once; ambiguous transport errors do not automatically
  replay external effects. Native OpenClaw-inspired outcome contract; no new
  provider, gateway, schema or interface changes.

- Backend image rebuilds no longer depend on HuggingFace for
  `ggml-base.bin` when a model is already present. `install-local-whisper.sh`
  seeds from `/tmp/whisper-seed`, `/tmp`, or `WHISPER_SEED_FILE` and copies
  `file://` / absolute `WHISPER_MODEL_URL` locally. Dockerfile
  `BUNDLE_WHISPER_MODEL=1` copies a context `ggml-base.bin` (Lenovo cached
  bin) so 429 during install is skipped.

- `BUNDLE_WHISPER_MODEL` is a global Dockerfile ARG (before the first
  `FROM`) so `FROM whisper-seed-${BUNDLE_WHISPER_MODEL}` parses as
  `whisper-seed-0` / `whisper-seed-1` instead of the invalid `whisper-seed-`.

- Production Alpine runner installs `bash` and probes `/bin/bash` as
  `appuser` (`BASH_VERSION` + `set -euo pipefail`) so SiraCode Planificar
  permission-resume does not `spawn /bin/bash ENOENT`. Whisper installer
  stays POSIX `sh`. No silent `sh` fallback.

- `/agentes` agent tasks no longer stay in "Pensando…" after a worker dies
  while the API process stays up. Live runners pulse a snapshot heartbeat;
  a runtime watchdog (OpenClaw-style no-output stall) marks stale
  `running`/`queued` snapshots `error` with `worker_stalled` so SSE/poll
  close instead of hanging. Boot recovery is unchanged. Disable with
  `AGENT_TASK_RUNTIME_WATCHDOG_DISABLED=1`.
- After an SSE drop on `/agentes`, the live job resumes from the durable
  event log (`GET /api/agent/task/:id/events?after=` + `Last-Event-ID`)
  instead of failing the chat. Resume keeps polling while the #579
  snapshot heartbeat is fresh; a `worker_stalled` reap surfaces a clear
  terminal error. Transient event-poll 5xx retries. Inspired by OpenClaw
  `agent.wait` / recoverable transport-close (MIT); SiraGPT-owned rewrite.
- Rejected final answers now stop as unverified rather than becoming successful
  after repeated rejection or on the last step. Judge timeouts, invalid verdicts
  and cancellation fail closed; bounded reviews are tied to draft and evidence.
- Versioned ReAct checkpoints preserve consumed attempts, elapsed runtime,
  failure/rejection counters and no-progress evidence. Invalid or exhausted
  checkpoints cannot silently restart previous operations.
- Trusted local read policy overrides exact builtin defaults; a read-looking
  name or remote hint cannot authorize parallelism or suppress a mutation.
  Uncacheable reads stay fresh. Repeated explicit no-ops are not new progress.
- Task stream closure no longer implies success. Verification/budget failures
  retain failed status through worker, chat, file snapshot and DB adapters;
  late inline progress writes cannot overwrite terminal metadata. Existing
  retry and recovery boundaries are tested without changing the interface.

- The native chat agent preserves historical instructions within a bounded
  context, treats reported tool failures as failures, keeps parallel tool
  results paired with unique calls, and re-reads current data after a write.
  Invalid tool groups stop before execution. Includes 57 new regression/unit
  cases; no interface, dependency or production configuration changes.

## [Next production release] — 2026-07-22

### Added

- SiraCode Phase 1: native coding-agent core at `backend/src/services/sira-code/`
  (independent rewrite inspired by anomalyco/opencode, MIT — not affiliated).
  `/api/opencode` now serves sessions natively (create, prompt, SSE, switch
  agent, cancel). Agents: Construir (write+bash) and Planificar (read-only;
  bash asks permission). `/agentes` composer has a Construir | Planificar
  tab. OPENCODE_SERVER_URL sidecar stays off. No F7 enable, no `/code` revival.

- SiraComputer F7.2 (IN_PROGRESS — waiting on CI frontend + desktop-f71 +
  desktop-f72): full Desktop
  Control Plane on `127.0.0.1:9000` (click/type/scroll/launch/navigate/exec/
  file/cursor/input_mode/mask; 423 Locked when human owns input),
  authenticated same-origin `/ws/desktop/:sessionId` proxy (token scoped
  userId/chatId, loopback noVNC only), and `DesktopScreen` RFB viewer
  whose first frame ends the black panel. Kill switch
  `SIRAGPT_DESKTOP_ENABLED` still fail-closed. The live computer
  orchestrator is unchanged. F7.3 (CU-loop) is not started.
- SiraComputer F7.1 (COMPLETED — unit provision gate green): real
  `E2BDesktopProvider` (isolated `@e2b/desktop` require, fail-closed without
  `E2B_API_KEY`) plus in-memory `DesktopSessionManager` warm pool
  (`DESKTOP_POOL_MIN=2`). New `/api/desktop` routes do not talk to the
  #484 orchestrator. Computer pane shows «Preparando escritorio…» instead
  of the generic black-panel error while starting or when the pool is warm.
- SiraComputer F7.0 (COMPLETED in CI): model-agnostic `DesktopProvider`
  (`create` / `destroy` / `health` / `screenshot`) plus the `sira-desktop`
  image (Xvfb :0, openbox, x11vnc/noVNC, xdotool, scrot, DCP on
  `127.0.0.1:9000`). E2B and full gVisor flags stay stubs. The live
  computer orchestrator from #484 is unchanged. Spec:
  `F7_SIRACOMPUTER_MASTER_SPEC.md`.

### Fixed

- Document recovery browser tests now distinguish bounded client/chat startup
  from task recovery, preserving the five-second recovery assertions and all
  desktop/mobile, reload, content and layout checks on cold CI development servers.

- Document edits with a source filename before the instruction now reach the
  source-preserving PPTX title path. Reloading a finished or failed agent task
  preserves the original user message and stops the matching assistant bubble.

- `hola` / saludos ya no entran a Extra/Max, thinking extendido ni al
  bucle de SiraCode (Construir/Planificar), aunque esos toggles estén
  activos. Respuesta directa, `disableAgentic`, sin test-time-compute.
  Instrucciones permanentes en `AGENTS.md` (raíz; no sustituye `.agents/`).
- Computer orchestrator image build no longer fails with `useradd: UID 1000`
  is not unique` on `node:22-bookworm` (that image already owns uid 1000).
  `compuser` is created by name; `docker exec -u compuser` is unchanged.
- `/agentes` computer pane («Pantalla de Siragpt») no longer shows raw
  «fetch failed». `POST /api/agent-computer/sessions` talks to a real
  `siragpt-computer-orchestrator:8090` on the iliagpt docker network, and
  embed URLs are `https://siragpt.com/sessions/:id/novnc/…` (not
  `computer.siragpt.com`, which 404s). Live Caddy stays
  `/home/user/deployments/iliagpt/Caddyfile` (`@sse` untouched); the only
  gateway edit is `handle /sessions/*`. Desktop cap default is 2 (8 OOM'd
  the Lenovo). `publish.sh` is not in this repo — see `deploy/iliagpt/`.
- The `/agentes` `@` Apps picker now shows official catalog logos
  (GitHub invertocat, LinkedIn in, X, Facebook f, and every other row
  with a `/conexiones-logos/` mark). Connected vs Conectar stays a
  label plus a small badge — the brand mark is no longer replaced by
  the generic green check/link square.
- App cards on `/conexiones` and `/gpts` use professional brand marks
  (local Simple Icons under `public/conexiones-logos/`, Clearbit /
  DuckDuckGo for real domains, and a generated monogram SVG for
  invented GPT-store hosts) instead of blurry Google `sz=128` favicons
  or blank tiles. Initials remain only after every image source fails.

### Added

- Sidebar nav lists **Apps** under GPTs (not in the Agentes/Empresas header).
  It opens `/conexiones` with the full connectable-app catalog and each app's logo.
- `/gpts` now has an Apps catalog under the GPT store so users can connect
  third-party apps (Indeed, LinkedIn, and the rest of the pasted complementos
  list) without leaving https://siragpt.com/gpts. Connection state is stored in
  `settings.apps`.
- Agent-loop hot path now calls the live #388 helpers: `retryToolWithBackoff`
  / `isRetryableToolFailure` on tool errors (timeout, ECONNRESET, 502),
  `repairTruncatedJson` re-invoke after a schema-repair miss, fail-closed
  stop after three consecutive repair failures or exhausted transient
  retries, `compactUntilTokenBudget` + 3H59 fact anchors before each
  `callModel`, and generate-stream `startCommentHeartbeat` with inclusive
  `honorLastEventId` replay when a seq ring exists. See
  `docs/mejoras/benchmark-capacidades.md`.
- Mobile downloads on `/descargas`: first-class iPhone section with the
  Safari "Añadir a pantalla de inicio" steps and an iOS install coach
  (Safari never fires `beforeinstallprompt`), a real Android APK download
  backed by `/api/mobile/releases` + `/api/mobile/download` (latest public
  GitHub QA/signed release, with a known-asset fallback), Chromium install
  prompt wiring via `PWAInstallPrompt`, and an honest "App Store (nativa
  Capacitor) — pendiente" status card listing the owner-only Apple steps
  (issue #6). Google Play remains owner-gated (issue #5); no store URLs
  are published until the listings exist.

### Changed

- `AGENTS.md` raíz reescrito en telégrafo (política dura + enrutado). Guía
  scoped en `ui/upstream/openclaw/AGENTS.md` para la Control UI vendored.
  Doctrina adaptada a SiraGPT (núcleo chico, caché de prompt, hola directo,
  un flujo canónico). No toca UI.

- Canonical product URL is `/agentes` (https://siragpt.com/agentes). Authenticated `/` redirects to `/agentes` so guests still see marketing on `/`; `/chat` and `/chat/:id` keep query/hash/id and land on `/agentes`. Same chat chrome; per-conversation computer overlay fail-closes if isolation is missing.
- Engine 3H60 (no UI): 32 fail-open helpers after 3H59 — tool-arg coerce/fence/enum
  + transient retry, A-B-A-B oscillation cut, faithful compact + query prune +
  pinned-memory recover, file-byte checkpoint / read-after-write hash / syntax
  revert, sandbox chunk cap + abort cleanup, SSE Last-Event-ID replay +
  comment heartbeat (no seq bump) + AbortController cancel, session
  single-writer + seq-gap wait, credit settle on error (never charge before
  first token). DeepSeek Flash/Pro only. See `docs/mejoras/benchmark-capacidades.md`.
- Chat Pensando uses professional LOADERS CELESTE v2 (bouncing `#38BDF8`
  bars + per-phase icons for search / Word / PDF / code / media). Stream
  updates swap icon + label only; success flashes ¡Listo! then collapses;
  failure shows the X state. See `docs/thinking-loaders.md`.
- Chat `/chat` UX, a11y, and OCR pass: attachments stay inside the user
  bubble at 1×, code blocks meet WCAG contrast with copy + URL linkification,
  the conversation rail is 46rem, thinking disclosures are keyboard-accessible,
  message actions collapse under `⋯`, DeepSeek ids render as Sira Pro / Sira
  Rápido, the send disc uses the brand token, the sidebar keeps history +
  credits, and client/server OCR upscales tiny banners before the model
  answers. See `docs/chat-ux-a11y-ocr-checklist.md`.
- Reduced the chat composer outline to a single `0.5px` hairline in light and
  dark themes, including hover and focus states.
- Every in-progress process uses the same three bouncing celeste bars
  (`#38BDF8`, `viewBox="10 40 45 50"`). `ThinkingIndicator` no longer
  renders the red circular glyph.

### Fixed

- User chat bubbles no longer stack short words letter-by-letter (`h / o / l / a`).
  The outgoing row is full width; the bubble is `width: max-content` with
  `min-width: 44px`, `word-break: normal`, and `writing-mode: horizontal-tb`.

## [0.4.3 / backend 1.3.3] — Cycles 171-180 milestone — 2026-05-20

Eighth decade past the centenarian. **PATCH** bumps (root
`0.4.2 → 0.4.3`, backend `1.3.2 → 1.3.3`) — a small celebratory
ten-cycle marker. Cycles 171-180 expanded admin audit search, prisma
schema validation, service-worker hardening, bundle analyzer, and a
broad rate-limit sweep across API keys, webhooks, Slack, invites, and
announcements. No public API breaks. See `docs/cycles/CYCLE_180.md`
for the milestone narrative.

### Added
- **Cycle 180 — milestone consolidation**: `docs/cycles/CYCLE_180.md`
  marker doc + CHANGELOG cycles 171-180 sweep + PATCH version bump to
  `0.4.3 / 1.3.3` (small celebratory ten-cycle marker; no public API
  breaks).
- **Cycle 179 — announcement create rate limit**: per-org rate limit
  on announcement create to prevent broadcast spam against members.
- **Cycle 178 — invite create+accept rate limits**: rate limits on
  invite create + accept to harden onboarding flow against
  enumeration and spam.
- **Cycle 177 — org Slack rate limits**: rate limits on org Slack
  webhook configure / test endpoints with audit emit on 429.
- **Cycle 176 — webhook create+delete rate limits**: rate limits on
  webhook create + delete to absorb misbehaving integrations or
  scripted abuse.
- **Cycle 175 — org API key rate limits**: per-IP + per-user rate
  limits applied to API-key create/rotate/revoke endpoints with
  structured 429 responses and audit emit.
- **Cycle 174 — SW hardening + bundle analyzer**: service worker
  cache versioning + safer fetch fallback; `@next/bundle-analyzer`
  wired behind an env flag for on-demand bundle introspection.
- **Cycle 173 — prisma format + schema-validate test**:
  `prisma format` applied across `schema.prisma`; new test asserts
  the formatted file is canonical and a schema validity check runs in
  CI.
- **Cycle 172 — per-org audit search**:
  `GET /orgs/:id/audit-logs/search` scoped to a single org with
  filter by actor, action, tag, time range, and free-text on
  payload; RBAC-gated to org owners and admins.
- **Cycle 171 — /admin/audit-logs/search endpoint**: global admin
  audit search across orgs with filter by actor, action, tag, time
  range, and free-text on payload.

### Changed
- Root `package.json` `0.4.2 → 0.4.3` and `backend/package.json`
  `1.3.2 → 1.3.3` (**PATCH**; small celebratory ten-cycle marker; no
  public API breaks).
- Lint ratchet held at `--max-warnings 44`.

## [0.4.2 / backend 1.3.2] — Cycles 161-170 milestone — 2026-05-20

Seventh decade past the centenarian. **PATCH** bumps (root
`0.4.1 → 0.4.2`, backend `1.3.1 → 1.3.2`) — a small celebratory
ten-cycle marker. Cycles 161-170 expanded observability metrics, cron
admin surface, org-transfer governance, audit-log tag indexing and
CSV export, and org-scoped broadcast notifications. No public API
breaks. See `docs/cycles/CYCLE_170.md` for the milestone narrative.

### Added
- **Cycle 170 — milestone consolidation**: `docs/cycles/CYCLE_170.md`
  marker doc + CHANGELOG cycles 161-170 sweep + PATCH version bump to
  `0.4.2 / 1.3.2` (small celebratory ten-cycle marker; no public API
  breaks).
- **Cycle 169 — org-scoped broadcast notifications**:
  `POST /orgs/:id/broadcast` fans out a notification to all org
  members with delivery tracking and per-member dismiss.
- **Cycle 168 — writeAuditLog tags + 5 critical writers tagged**:
  `writeAuditLog` accepts `tags: string[]`; 5 critical writers (auth,
  org-transfer, billing, api-key, webhook) emit structured tags for
  the new byTags filter.
- **Cycle 167 — audit-query.byTags filter**: `auditQuery.byTags([...])`
  filters audit rows by tag intersection; backed by a tag index for
  fast lookup.
- **Cycle 166 — org audit-logs CSV export**:
  `GET /orgs/:id/audit-logs.csv` streams the org audit log as CSV
  with quota integration from cycle 158.
- **Cycle 165 — pending transfer sweep + list endpoint**: periodic
  sweep expires stale pending transfers; admin list endpoint surfaces
  all pending transfers with filter by org / recipient / state.
- **Cycle 164 — org transfer approval policy + OrgPendingTransfer**:
  org ownership transfers require recipient approval;
  `OrgPendingTransfer` model holds pending state with TTL.
- **Cycle 163 — cron nextRuns helper + admin extension**: `nextRuns()`
  helper computes the next N firings per job; admin cron-jobs page
  surfaces upcoming schedule for forecasting.
- **Cycle 162 — API key request histogram + active gauge**: per-key
  request latency histogram + active-keys gauge with labels for org,
  status, and route family.
- **Cycle 161 — org members gauge metric**: Prometheus gauge tracking
  active members per org with periodic refresh, exposed on
  `/metrics`.

### Changed
- Root `package.json` `0.4.1 → 0.4.2` and `backend/package.json`
  `1.3.1 → 1.3.2` (**PATCH**; small celebratory ten-cycle marker; no
  public API breaks).
- Lint ratchet held at `--max-warnings 44`.

## [0.4.1 / backend 1.3.1] — Cycles 151-160 milestone — 2026-05-20

Sixth decade past the centenarian. **PATCH** bumps (root
`0.4.0 → 0.4.1`, backend `1.3.0 → 1.3.1`) — a small celebratory
ten-cycle marker. Cycles 151-160 hardened org-level governance:
retention sweeps, webhook DLQ + bulk ops, API-key bulk admin,
provider preference + cost caps, audit retention/export quotas, and
an org activity feed. No public API breaks. See
`docs/cycles/CYCLE_160.md` for the milestone narrative.

### Added
- **Cycle 160 — milestone consolidation**: `docs/cycles/CYCLE_160.md`
  marker doc + CHANGELOG cycles 151-160 sweep + PATCH version bump to
  `0.4.1 / 1.3.1` (small celebratory ten-cycle marker; no public API
  breaks).
- **Cycle 159 — org activity feed**: unified
  `GET /orgs/:id/activity` feed merges audit, webhook, member, and
  billing events into a single paginated stream with type filters.
- **Cycle 158 — per-org audit retention + export quota**: per-org
  audit retention window override and monthly export quota with usage
  counter and admin override.
- **Cycle 157 — org AI provider preference + cost cap**: orgs can pin
  a preferred AI provider (with fallback) and set a monthly cost cap
  with soft-warn / hard-stop thresholds.
- **Cycle 156 — webhook maxRetries + filters**: per-webhook
  `maxRetries` override (defaults to org policy) and event-type /
  status filters for the admin webhook listing.
- **Cycle 155 — webhook bulk toggle + delete**: admin endpoints to
  bulk enable/disable and bulk delete org webhooks with confirmation
  and audit trail.
- **Cycle 154 — api-keys bulk-revoke + CSV**: admin can bulk-revoke
  API keys by selection or filter and export the inventory to CSV
  with redacted secrets.
- **Cycle 153 — org webhook DLQ + retry**: failed webhook deliveries
  land in a per-org dead-letter queue with admin retry endpoint and
  delivery-attempt history.
- **Cycle 152 — audit archive 3y sweep + cron jobs admin**: audit
  rows older than the 3-year retention horizon are archived to cold
  storage; admin cron jobs page surfaces last-run / next-run / state.
- **Cycle 151 — stale SystemSettings sweep**: periodic sweep prunes
  orphaned / unreferenced SystemSettings rows and emits a janitor
  metric for the admin dashboard.

### Changed
- Root `package.json` `0.4.0 → 0.4.1` and `backend/package.json`
  `1.3.0 → 1.3.1` (**PATCH**; small celebratory ten-cycle marker; no
  public API breaks).
- Lint ratchet held at `--max-warnings 44` (tightened from 45).

## [0.4.0 / backend 1.3.0] — Cycles 141-150 milestone — 2026-05-19

Half-century past the centenarian. **MINOR** bumps (root
`0.3.4 → 0.4.0`, backend `1.2.4 → 1.3.0`) — the 50-cycle landmark
lands alongside a significant federated-security surface (WebAuthn /
SAML / OIDC) plus operational-health plumbing (cron + queue metrics,
idle-org / idle-user detection). No public API breaks. See
`docs/cycles/CYCLE_150.md` for the milestone narrative.

### Added
- **Cycle 150 — milestone consolidation**: `docs/cycles/CYCLE_150.md`
  marker doc + CHANGELOG cycles 141-150 sweep + MINOR version bump to
  `0.4.0 / 1.3.0` (50-cycle landmark + federated-security additions).
- **Cycle 149 — idle users detection**: sweep flags users with no
  session activity over a configurable window; powers the lifecycle
  UI with `idleSince` + `idleDays`.
- **Cycle 148 — idle orgs detection**: sweep flags orgs with no member
  activity over a configurable window; surfaces in admin org list
  with `idleSince` + `idleDays`.
- **Cycle 147 — cron health metrics + queues snapshot**: per-job
  last-run / next-run / last-error / last-duration metrics, plus
  aggregate queue snapshot endpoint for the admin dashboard.
- **Cycle 146 — totpSetupInitiated + audit byApiKey**:
  `totpSetupInitiated` telemetry counter for the TOTP enrolment
  funnel; audit log now records the acting `byApiKey` when a request
  was authenticated via API key rather than a session.
- **Cycle 145 — SSO identities list + unlink**:
  `GET /me/sso/identities` surfaces linked external identities;
  `DELETE /me/sso/identities/:id` unlinks with re-auth gating + audit.
- **Cycle 144 — SSO provisioning policies + SSOIdentity**: `SSOIdentity`
  model links external `(provider, subject)` to local users; org-level
  just-in-time provisioning policies (auto-create / require-invite /
  deny).
- **Cycle 143 — OIDC handler + unified SSO dispatch**: OIDC
  authorization-code flow + a unified `/sso/callback` dispatcher that
  fans out to SAML / OIDC / passkey handlers by provider key.
- **Cycle 142 — SAML response handler**: SAML 2.0 IdP-initiated
  handler with signed-assertion verification, attribute mapping, and
  replay-nonce protection.
- **Cycle 141 — WebAuthn / Passkey scaffold**: third-factor scaffold —
  challenge / registration / authentication endpoints,
  `WebAuthnCredential` storage, rpId / origin config.

### Changed
- Root `package.json` `0.3.4 → 0.4.0` and `backend/package.json`
  `1.2.4 → 1.3.0` (**MINOR**; 50-cycle landmark + federated-security
  surface; no public API breaks).
- Lint ratchet held at `--max-warnings 45` (unchanged since cycle 60).

## [0.3.4 / backend 1.2.4] — Cycles 131-140 milestone — 2026-05-19

Fourth decade past the centenarian. PATCH bumps only (root
`0.3.3 → 0.3.4`, backend `1.2.3 → 1.2.4`) — cycles 131-140 turned
phone-based and time-based second-factor authentication into a
first-class subsystem with no public API breaks. See
`docs/cycles/CYCLE_140.md` for the milestone narrative.

### Added
- **Cycle 140 — milestone consolidation**: `docs/cycles/CYCLE_140.md`
  marker doc + CHANGELOG cycles 131-140 sweep + PATCH version bump to
  `0.3.4 / 1.2.4`.
- **Cycle 139 — org-enforce 2FA requirement**: org-level setting
  `require2FA`; members without an enrolled second factor are blocked
  at login until they enrol, with grace-period support.
- **Cycle 138 — 2FA disable + /me flags**: disable endpoints for both
  SMS and TOTP factors (re-auth gated); `GET /me` exposes
  `twoFactorSmsEnabled` / `twoFactorTotpEnabled` flags for the UI.
- **Cycle 137 — partial-session sweep + TOTP recovery codes**: cron
  sweep expires stale `PartialSession` rows; one-time recovery codes
  generated at TOTP enrolment, hashed at rest, single-use on verify.
- **Cycle 136 — TOTP login gate + PartialSession**: login flow
  extended with a TOTP-required branch; intermediate `PartialSession`
  model carries the pre-2FA state until the second factor is provided.
- **Cycle 135 — TOTP 2FA scaffold**: RFC 6238 TOTP generator /
  verifier, secret provisioning (otpauth URI + QR-friendly payload),
  `User.twoFactorTotpSecret` storage.
- **Cycle 134 — 2FA opt-in + login gate**: opt-in endpoint to enable
  SMS 2FA on the current account; login flow gated to require the SMS
  OTP step before issuing the session token.
- **Cycle 133 — 2FA SMS scaffold**: SMS second-factor scaffold reusing
  phone-verification primitives; `User.twoFactorSmsEnabled` flag and
  per-login OTP challenge persistence.
- **Cycle 132 — phone verification + journey test fix**: phone-number
  verification flow (challenge + verify endpoints, 6-digit OTP, TTL'd
  challenge store) plus a flaky journey test stabilised.
- **Cycle 131 — SMS Twilio scaffold**: Twilio provider wiring,
  env-driven config (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
  `TWILIO_FROM`), thin `sms.send()` service with isolated error
  handling.

### Changed
- Root `package.json` `0.3.3 → 0.3.4` and `backend/package.json`
  `1.2.3 → 1.2.4` (PATCH; no public API breaks).
- Lint ratchet held at `--max-warnings 45` (unchanged since cycle 60).

## [0.3.3 / backend 1.2.3] — Cycles 121-130 milestone — 2026-05-19

Third decade past the centenarian. PATCH bumps only (root
`0.3.2 → 0.3.3`, backend `1.2.2 → 1.2.3`) — cycles 121-130 turned
org-internal broadcast and user-level inbox plumbing into first-class
subsystems with no public API breaks. See `docs/cycles/CYCLE_130.md`
for the milestone narrative.

### Added
- **Cycle 130 — milestone consolidation**: `docs/cycles/CYCLE_130.md`
  marker doc + CHANGELOG cycles 121-130 sweep + PATCH version bump to
  `0.3.3 / 1.2.3`.
- **Cycle 129 — notification sweep + webpush critical**: cron sweep
  archives notifications past their `expiresAt`; `critical`-severity
  notifications additionally trigger web push delivery to subscribed
  devices (best-effort, isolated from inbox write).
- **Cycle 128 — user notifications inbox**: per-user `Notification`
  model + inbox endpoints (`GET /me/notifications`, mark-read,
  mark-all-read), decoupled from announcement reads so direct/system
  notifications share the surface.
- **Cycle 127 — announcement /reads + /unread**:
  `GET /org/announcements/:id/reads` (admin view of read receipts)
  and `GET /org/announcements/unread` (current user's unread list).
- **Cycle 126 — announcement reads + ack trigger**:
  `OrgAnnouncementRead` junction table tracking per-user read receipts;
  `org.announcement.ack` webhook trigger emitted on mark-read.
- **Cycle 125 — announcement pagination + PUT**: cursor pagination on
  the announcement listing; `PUT /org/announcements/:id` for full
  updates (alongside existing PATCH for partial fields).
- **Cycle 124 — accept-needs-verif fix + announcement sweep**: fix
  for the invite-accept path requiring email verification before
  membership; expired announcements swept by cron and archived
  without losing the audit trail.
- **Cycle 123 — announcement trigger + critical bulk email**:
  announcement publish emits `org.announcement.published` webhook;
  `critical` severity announcements fan out via batched, rate-limited
  bulk email to all org members.
- **Cycle 122 — OrgAnnouncement model + endpoints**: new Prisma
  model (title, body, severity, `scheduledAt`, `expiresAt`) + CRUD
  endpoints under `/org/announcements`.
- **Cycle 121 — pagination audit + sessions**: repo-wide listing
  audit for missing cursor pagination; sessions listing converted to
  cursor pagination so admin UIs never hit unbounded result sets.

### Changed
- Root `package.json` `0.3.2 → 0.3.3` and `backend/package.json`
  `1.2.2 → 1.2.3` (PATCH; no public API breaks).
- Lint ratchet held at `--max-warnings 45` (unchanged since cycle 60).

## [0.3.2 / backend 1.2.2] — Cycles 111-120 milestone — 2026-05-19

Second decade past the centenarian. PATCH bumps only (root
`0.3.1 → 0.3.2`, backend `1.2.1 → 1.2.2`) — cycles 111-120 hardened
rate-limiting, webhooks and API-key lifecycle plus org observability
with no public API breaks. See `docs/cycles/CYCLE_120.md` for the
milestone narrative.

### Added
- **Cycle 120 — milestone consolidation**: `docs/cycles/CYCLE_120.md`
  marker doc + CHANGELOG cycles 111-120 sweep + PATCH version bump to
  `0.3.2 / 1.2.2`.
- **Cycle 119 — webhook pagination + toggle**: cursor pagination on
  the webhook listing plus per-webhook enable/disable toggle without
  losing configuration or delivery history.
- **Cycle 118 — API keys pagination + search**: cursor pagination +
  name search on the API keys listing so admin UIs scale to large
  fleets.
- **Cycle 117 — webhook user cap + org stats**: per-user webhook
  quota enforced at create-time; new `/org/stats` endpoint summarises
  members, API keys, webhooks, sessions and recent activity.
- **Cycle 116 — revoke-all sessions + password audit**: single
  endpoint to revoke all of a user's active sessions; password
  change/reset events recorded in the audit trail with source IP and
  user-agent.
- **Cycle 115 — forecast alerts + webhook latency**: cost/usage
  forecaster emits alerts when projected month-end spend exceeds
  budget; webhook delivery latency captured per attempt and surfaced
  in the health endpoint.
- **Cycle 114 — trigger unknown guard + endpoint usage**: webhook
  trigger emission validates events against the registered catalogue
  and refuses unknown events; per-endpoint usage counters expose
  hot/cold routes.
- **Cycle 113 — payload-size + ApiKey soft-delete**: explicit
  per-route payload size guard with friendly 413 responses; ApiKey
  deletion is soft (tombstone + `deletedAt`) preserving audit linkage.
- **Cycle 112 — webhook glob events + nonce replay**: webhook
  subscriptions accept glob event patterns; inbound webhook receivers
  persist nonces and reject replays within the freshness window.
- **Cycle 111 — per-key rate limit + audit sampling**: per-API-key
  RPS budget on top of the existing per-IP limiter; configurable
  audit log sampling rate.

### Changed
- Lint ratchet held at `--max-warnings 45` across cycles 111-120.
- Root `package.json` version `0.3.1 → 0.3.2` (PATCH).
- Backend `package.json` version `1.2.1 → 1.2.2` (PATCH).
- Outbound webhook subscriptions support glob event patterns (cycle 112).
- ApiKey deletion semantics changed to soft-delete with tombstone
  (cycle 113) — listings exclude tombstones by default.

### Fixed
- Webhook replay attacks within the signature freshness window
  rejected via persisted nonce store (cycle 112).
- Unknown webhook trigger events no longer silently emit — explicit
  guard refuses them (cycle 114).
- Webhook delivery latency was previously invisible; now captured
  per attempt (cycle 115).

### Security
- Per-API-key RPS limit prevents single-key abuse (cycle 111).
- Webhook nonce replay defence (cycle 112).
- Per-route payload-size guard prevents oversized-body DoS (cycle 113).
- Webhook trigger unknown-event guard prevents typo-driven event
  injection (cycle 114).
- Revoke-all sessions endpoint enables incident response (cycle 116).
- Password change/reset events now in audit trail with IP + UA
  (cycle 116).
- Per-user webhook cap prevents quota exhaustion by a single user
  (cycle 117).

## [0.3.1 / backend 1.2.1] — Cycles 101-110 milestone — 2026-05-19

First decade past the centenarian. PATCH bumps only (root
`0.3.0 → 0.3.1`, backend `1.2.0 → 1.2.1`) — cycles 101-110 deepened
org tenancy, communications and lifecycle polish with no public API
breaks. See `docs/cycles/CYCLE_110.md` for the milestone narrative.

### Added
- **Cycle 110 — milestone consolidation**: `docs/cycles/CYCLE_110.md`
  marker doc + CHANGELOG cycles 101-110 sweep + PATCH version bump to
  `0.3.1 / 1.2.1`.
- **Cycle 109 — bulk invite + members CSV**: bulk-invite endpoint
  accepting a list of emails with per-row validation + partial
  success; members list exportable as CSV for admin offboarding/audit.
- **Cycle 108 — org member plan caps + /limits endpoint**: per-plan
  member caps enforced at invite-time; new `/limits` endpoint exposes
  current org quotas and usage in a single call.
- **Cycle 107 — email prefs + retry queue**: per-user notification
  preferences (categories opt-in/out) and a retry queue for transient
  SMTP failures with backoff + DLQ.
- **Cycle 106 — removal + ownership transfer emails**: dedicated
  templates for removal-from-org and ownership-transfer events with
  auditable context.
- **Cycle 105 — org member email notifications**: invites, accepts
  and role changes trigger templated email notifications to affected
  members + org admins.
- **Cycle 104 — webhook secret grace + inactive API key sweeps**:
  rotated webhook secrets accept the previous secret during a grace
  window; inactive API keys auto-disabled after a configurable idle
  period.
- **Cycle 103 — webhook secret rotate + v2 algorithm**: rotate
  endpoint plus stronger v2 HMAC signing algorithm for outbound
  webhooks.
- **Cycle 102 — OTel user attrs + budget hard enforce**: user/org IDs
  propagated as OTel span attributes; budget thresholds now hard-stop
  AI calls instead of soft-warning.
- **Cycle 101 — ApiKey sweep + usedScopes**: periodic sweep tracking
  the set of scopes actually exercised by each API key (`usedScopes`),
  surfacing over-permissioned keys.

### Changed
- Lint ratchet held at `--max-warnings 45` across cycles 101-110.
- Root `package.json` version `0.3.0 → 0.3.1` (PATCH).
- Backend `package.json` version `1.2.0 → 1.2.1` (PATCH).
- Outbound webhook signatures default to v2 HMAC (cycle 103).
- Budget enforcement is now hard-stop instead of soft-warn (cycle 102).

### Fixed
- Over-permissioned API keys are now visible via `usedScopes` (cycle 101).
- Transient SMTP failures no longer drop notifications — retried with
  backoff and DLQ (cycle 107).
- Inactive API keys no longer linger indefinitely (cycle 104).

### Security
- API keys auto-disabled after configurable idle period (cycle 104).
- Webhook secret rotation with grace window prevents delivery gaps
  while preserving rotation hygiene (cycles 103, 104).
- Stronger v2 HMAC algorithm for webhook signing (cycle 103).
- Budget hard-stop prevents runaway AI spend (cycle 102).
- OTel user attribution improves forensic traceability (cycle 102).

## [0.3.0 / backend 1.2.0] — Cycles 91-100 CENTENARIAN milestone — 2026-05-19

Centenarian marker — **100 continuous improvement cycles**. MINOR
version bumps to celebrate the milestone (root `0.2.5 → 0.3.0`, backend
`1.1.5 → 1.2.0`). Cycles 91-100 closed the auth + tenancy + cost +
observability story with no public API breaks. See
`docs/cycles/CYCLE_100.md` for the milestone narrative.

### Added
- **Cycle 100 — CENTENARIAN milestone consolidation**:
  `docs/cycles/CYCLE_100.md` marker doc + CHANGELOG cycles 91-100 sweep
  + MINOR version bump to `0.3.0 / 1.2.0`.
- **Cycle 99 — cost 13-month archive + 3-layer report**: `CostUsageDaily`
  trimmed to a rolling 13-month window with older months archived;
  unified three-layer report (snapshot + summary + trend) under
  `/admin/system-report`.
- **Cycle 98 — CostUsageDaily persistence + merged reports**: daily
  cost rollups persisted in `CostUsageDaily` instead of recomputed;
  admin cost/usage reports merged into a single response shape.
- **Cycle 97 — webhook DLQ + system-snapshot**: failed webhook
  deliveries land in a dead-letter queue with replay endpoint;
  `/admin/system-snapshot` returns a point-in-time JSON capture of
  platform state.
- **Cycle 96 — SSO domain claim + verify-email rate limit**: orgs can
  claim email domains for SSO routing (DNS TXT verified);
  `verify-email` and `resend` endpoints rate-limited per IP + per email.
- **Cycle 95 — system-summary + budget alerts**: `/admin/system-summary`
  aggregates orgs, users, jobs, RPS, cost in one call; per-org budget
  alerts when monthly spend crosses configured thresholds.
- **Cycle 94 — verif token sweep + emailVerified /me**: scheduled
  cleanup of expired/used verification tokens; `/me` returns
  `emailVerified` so the UI can gate features.
- **Cycle 93 — email verification flow**: signed verification tokens,
  `POST /auth/verify-email`, resend cooldown, and `emailVerified`
  timestamp on the User record.
- **Cycle 92 — cost forecast + cron stale alerts**: linear projection
  of monthly AI spend from rolling daily usage; cron heartbeat tracker
  flags jobs missing their expected cadence.
- **Cycle 91 — API key rotate + webhook health**: `POST /api-keys/:id/rotate`
  issues a new secret keeping id and scopes; webhook health endpoint
  surfaces success/failure rates per subscriber.

### Changed
- Lint ratchet held at `--max-warnings 45` across cycles 91-100.
- Root `package.json` version `0.2.5 → 0.3.0` (MINOR for milestone).
- Backend `package.json` version `1.1.5 → 1.2.0` (MINOR for milestone).
- Admin cost/usage reports merged into a single response shape (cycle 98).

### Fixed
- Cron jobs that miss their cadence are now detected and alerted (cycle 92).
- Cost rollups no longer recomputed on every report request (cycle 98).
- Stability fixes carried in feature cycles. See individual cycle
  entries for specifics.

### Security
- Email verification tokens with signed payloads + expiry sweep (cycles 93, 94).
- Per-IP + per-email rate limit on `verify-email` + `resend` (cycle 96).
- SSO domain claim with DNS TXT verification (cycle 96).
- API key rotation without losing id/scopes (cycle 91).
- Webhook DLQ prevents silent failure of outbound deliveries (cycle 97).

### Removed
- `CostUsageDaily` rows older than 13 months trimmed to archive (cycle 99).

## [0.2.5 / backend 1.1.5] — Cycles 81-90 milestone — 2026-05-19

Ninth-decade marker. Patch bumps only (root `0.2.4 → 0.2.5`, backend
`1.1.4 → 1.1.5`) — cycles 81-90 focused on settings hardening, export
integrity, cost observability and SSO scaffolding with no public API
breaks. See `docs/cycles/CYCLE_90.md` for the milestone narrative.

### Added
- **Cycle 90 — milestone consolidation**: `docs/cycles/CYCLE_90.md`
  marker doc + CHANGELOG cycles 81-90 sweep + version bump to
  `0.2.5 / 1.1.5`.
- **Cycle 89 — requireScope + API key counter**: `requireScope`
  middleware enforces per-route scope clearance; per-API-key invocation
  counter for rate + usage analytics.
- **Cycle 88 — API keys org-scoped + bearer fallthrough**: API keys
  carry `orgId` and scope authorization; bearer auth falls through to
  API key when JWT absent.
- **Cycle 87 — SSO scaffold + cost-tracker edges**: SAML and OIDC route
  stubs returning 501 Not Implemented; cost-tracker edge cases
  (negative duration, zero tokens, missing model) hardened.
- **Cycle 86 — AI cost alerts + SSE metrics**: threshold-based AI cost
  alert notifier; SSE channel metrics (open/close/heartbeat) surfaced.
- **Cycle 85 — members cache + usage-trend**: short-TTL cache for member
  rosters; `usage-trend` endpoint exposes per-org trend deltas.
- **Cycle 84 — maintenance metric + locale drift detector**:
  maintenance-mode short-circuits emit metric; locale drift detector
  flags missing/extra keys across translation bundles.
- **Cycle 83 — GDPR export metrics + SearchPanel retry**: counters and
  histograms for GDPR export jobs; SearchPanel UI gains retry on
  transient failure.
- **Cycle 82 — export integrity SHA-256 + CSRF in login/register**:
  exports emit SHA-256 manifest for tamper detection; CSRF tokens
  enforced on login + register flows.
- **Cycle 81 — zod settings + member activity**: strict zod schema
  validation for org settings JSON; per-member activity feed surfacing
  recent actions.

### Changed
- Lint ratchet held at `--max-warnings 45` across cycles 81-90.
- Root `package.json` version `0.2.4 → 0.2.5`.
- Backend `package.json` version `1.1.4 → 1.1.5`.

### Fixed
- Cost-tracker edge cases hardened (cycle 87).
- Stability fixes carried in feature cycles. See individual cycle
  entries for specifics.

### Security
- CSRF tokens on login + register (cycle 82).
- Export integrity SHA-256 manifests (cycle 82).
- Zod schema validation on org settings (cycle 81).
- API key org-scoping + scope-based authorization (cycles 88, 89).
- SSO scaffolding stubs returning 501 until promoted (cycle 87).

### Removed
- None in cycles 81-90.

## [0.2.4 / backend 1.1.4] — Cycles 71-80 milestone — 2026-05-19

Eighth-decade marker. Patch bumps only (root `0.2.3 → 0.2.4`, backend
`1.1.3 → 1.1.4`) — cycles 71-80 focused on org lifecycle, billing and
governance surface with no public API breaks. See
`docs/cycles/CYCLE_80.md` for the milestone narrative.

### Added
- **Cycle 80 — milestone consolidation**: `docs/cycles/CYCLE_80.md`
  marker doc + CHANGELOG cycles 71-80 sweep + version bump to
  `0.2.4 / 1.1.4`.
- **Cycle 79 — metadata.orgId augment + SSE events**: request metadata
  augmented with resolved `orgId` for every authenticated request; SSE
  event envelope carries org scope for downstream consumers.
- **Cycle 78 — org audit feed + settings JSON**: per-org audit feed
  endpoint with cursor pagination; freeform settings JSON blob per org
  with schema validation.
- **Cycle 77 — invitation lifecycle hooks**: pre/post hooks for invite
  create/accept/revoke with audit + Slack notification fan-out.
- **Cycle 76 — ownership transfer + leave**: atomic ownership transfer
  with at-least-one-owner invariant; member leave flow with re-assignment.
- **Cycle 75 — org billing upgrade + summary**: upgrade flow endpoint
  with plan transitions and prorated handling; per-org billing summary.
- **Cycle 74 — top-models + org Slack**: `top-models` analytics endpoint
  ranking model usage per org; per-org Slack webhook notifier for
  high-signal events.
- **Cycle 73 — audit archive + role-gated flags**: older AuditLog rows
  archived to cold table; feature flag toggles guarded by role clearance.
- **Cycle 72 — maintenance mode + quarterly export**: global maintenance
  flag short-circuits writes with friendly 503; quarterly export job
  dumps aggregated usage to long-term storage.
- **Cycle 71 — job-utils retry**: shared retry helper for scheduled jobs
  with exponential backoff + jitter and audit-logged final failures.

### Changed
- Lint ratchet held at `--max-warnings 45` across cycles 71-80.
- Root `package.json` version `0.2.3 → 0.2.4`.
- Backend `package.json` version `1.1.3 → 1.1.4`.

### Fixed
- Stability fixes carried in feature cycles. See individual cycle entries
  for specifics (no standalone fix-only cycle in this band).

### Security
- Role-gated feature flag toggles (cycle 73).
- Ownership-transfer invariant guard (cycle 76).
- Invitation lifecycle hooks with audit fan-out (cycle 77).
- Org settings JSON schema validation (cycle 78).

### Removed
- None in cycles 71-80.

## [0.2.3 / backend 1.1.3] — Cycles 61-70 milestone — 2026-05-19

Seventh-decade marker. Patch bumps only (root `0.2.2 → 0.2.3`, backend
`1.1.2 → 1.1.3`) — cycles 61-70 were lifecycle hygiene, multi-tenant
scoping, and OTel depth with no public API breaks. See
`docs/cycles/CYCLE_70.md` for the milestone narrative.

### Added
- **Cycle 70 — milestone consolidation**: `docs/cycles/CYCLE_70.md`
  marker doc + CHANGELOG cycles 61-70 sweep + version bump to
  `0.2.3 / 1.1.3`.
- **Cycle 69 — HTTP span middleware + RPS wiring**: central OTel HTTP
  span middleware wrapping every `/api/*` route with route template,
  status, duration; per-org RPS gauge wired from middleware.
- **Cycle 68 — OTel spans + per-org RPS**: extra spans across AI
  request lifecycle; per-org requests-per-second gauge exported on
  `/metrics`.
- **Cycle 67 — SSE resume + prompt-injection detector**: resumable SSE
  with `Last-Event-ID` replay window; lightweight prompt-injection
  heuristic detector wired into chat ingress.
- **Cycle 66 — byOrg audit filter + session list/revoke**: audit query
  `byOrg` filter with clearance check; admin endpoints to list active
  sessions per user and revoke individual session tokens.
- **Cycle 65 — org-scoped webhooks + cost groupBy=org**: webhook
  signing keys + delivery bound to org; cost endpoint
  `groupBy=org` aggregation.
- **Cycle 64 — cron health probe + onboarding cache**:
  `/api/admin/cron/health` last-run + status per scheduled job;
  onboarding cache layer for first-load cold paths.
- **Cycle 63 — AuditLog actorId index + featureFlags**: composite
  index on `(actorId, createdAt desc)`; feature flag service with
  per-org overrides and TTL cache.
- **Cycle 62 — hourly session sweep**: sweep job collapsing idle
  sessions and evicting expired records from session-manager.
- **Cycle 61 — ApiUsage prune 90d job**: scheduled cron deleting
  ApiUsage rows older than 90 days (configurable via
  `SIRAGPT_APIUSAGE_TTL_DAYS`).

### Changed
- Lint ratchet held at `--max-warnings 45` across cycles 61-70.
- Root `package.json` version `0.2.2 → 0.2.3`.
- Backend `package.json` version `1.1.2 → 1.1.3`.

### Fixed
- Stability fixes carried in feature cycles. See individual cycle entries
  for specifics (no standalone fix-only cycle in this band).

### Security
- Prompt-injection detector wired into chat ingress (cycle 67).
- byOrg audit filter with clearance check (cycle 66).
- Org-scoped webhook signing keys + delivery policies (cycle 65).
- Session list + revoke admin endpoints (cycle 66).

### Removed
- None in cycles 61-70.

## [0.2.2 / backend 1.1.2] — Cycles 51-60 milestone — 2026-05-19

Sixth-decade marker. Patch bumps only (root `0.2.1 → 0.2.2`, backend
`1.1.1 → 1.1.2`) — cycles 51-60 were security hardening, observability,
and admin UX with no public API breaks. See `docs/cycles/CYCLE_60.md`
for the milestone narrative.

### Added
- **Cycle 60 — milestone consolidation**: `docs/cycles/CYCLE_60.md`
  marker doc + CHANGELOG cycles 51-60 sweep + version bump to
  `0.2.2 / 1.1.2`.
- **Cycle 59 — search filters**: advanced FTS filter params (date range,
  type, owner, tag) across documents + chats + artifacts.
- **Cycle 58 — bookmark folders**: nested folder model + drag-reorder API
  + per-folder ACLs.
- **Cycle 57 — AI metrics Prometheus**: `ai_*` counters/histograms
  (tokens, latency, cost, failover trips) exported on `/metrics`.
- **Cycle 56 — rotate-secret**: `scripts/rotate-jwt-secret.js` +
  `/api/admin/security/rotate-secret` with dual-key grace window.
- **Cycle 55 — webhook verifier**: HMAC `X-Sira-Signature` + timestamp
  skew check + replay nonce cache for all inbound webhooks.
- **Cycle 54 — audit CSV**: `/api/admin/audit/export.csv` streaming
  exporter with column allow-list and row-level redaction.
- **Cycle 53 — MTD trend endpoints**: month-to-date aggregations for
  `agentTaskTrend`, `signupTrend`, `uploadTrend` admin charts.
- **Cycle 52 — CORS validation**: strict origin allow-list with regex +
  wildcard subdomain support and explicit deny logging.
- **Cycle 51 — CSRF strict**: double-submit cookie hardened to
  `SameSite=Strict` + per-session token rotation + state-changing
  method enforcement on all `/api/*` mutating routes.

### Changed
- Lint ratchet tightened `49 → 45` across cycles 51-60.
- Root `package.json` version `0.2.1 → 0.2.2`.
- Backend `package.json` version `1.1.1 → 1.1.2`.

### Fixed
- Stability fixes carried in feature cycles. See individual cycle entries
  for specifics (no standalone fix-only cycle in this band).

### Security
- CSRF strict-mode enforcement (cycle 51).
- CORS origin validation + deny logging (cycle 52).
- Webhook HMAC verifier with replay protection (cycle 55).
- JWT secret rotation with dual-key grace window (cycle 56).
- Audit log CSV export with row-level redaction (cycle 54).

### Removed
- None in cycles 51-60.

## [0.2.1 / backend 1.1.1] — Cycles 41-50 milestone — 2026-05-19

Half-century marker. Patch bumps only (root `0.2.0 → 0.2.1`, backend
`1.1.0 → 1.1.1`) — cycles 41-50 were polish, hardening, and consolidation
with no public API breaks. See `docs/cycles/CYCLE_50.md` for the milestone
narrative and `docs/MILESTONE.md` for cumulative cycle 1-40 metrics.

### Added
- **Cycle 50 — milestone consolidation**: `docs/cycles/CYCLE_50.md`
  half-century marker doc + CHANGELOG cycles 41-50 sweep + version bump
  to `0.2.1 / 1.1.1`.
- **Cycles 41-49** — polish + extension wave covering:
  - Realtime: `/ws/realtime` presence + typing + cursor.
  - Multi-tenant: org invites + per-org quota enforcement consolidation.
  - Mobile: Capacitor + PWA + push + deep-links end-to-end.
  - Privacy: PII masker + content scrub + `/api/legal/*` endpoints.
  - AI: anomaly detector + cost tracker + model router refinements.
  - Search: Postgres FTS across documents + chats + artifacts.
  - Observability: `/metrics` ruleset + OpenAPI 462-route snapshot +
    Postman collection.

### Changed
- Lint ratchet held at `--max-warnings 49` across cycles 41-50 (down from
  56 at start of the band).
- Root `package.json` version `0.2.0 → 0.2.1`.
- Backend `package.json` version `1.1.0 → 1.1.1`.

### Fixed
- Stability fixes carried in feature cycles (no standalone fix-only cycle
  in this band). See individual cycle entries below for specifics.

### Security
- Cumulative posture maintained: CSRF, session fingerprint binding,
  strict CSP, helmet, JWT `aud`/`iss`, granular audit log. No new audit
  issues introduced in cycles 41-50; baseline of 17 historical issues
  remains resolved.

### Removed
- None in cycles 41-50. (`xlsx` removal landed in cycle 37, see
  `[0.2.0]` section.)

## [0.2.0 / backend 1.1.0] — Cycles 31-40 milestone — 2026-05-19

Milestone consolidation release. Root package bumped `0.1.0 → 0.2.0`; backend
bumped `1.0.0 → 1.1.0`. Minor bumps only — no public API breaks.
See `docs/MILESTONE.md` for cumulative metrics across cycles 1-40.

### Added
- **Cycle 40 — milestone consolidation**: `docs/MILESTONE.md` cumulative metrics,
  comprehensive CHANGELOG sweep, CONTRIBUTING.md patterns section.
- **Cycle 39 — frontend perf**: dynamic editors split + chat-interface split +
  asset trim + Web Vitals reporting (`435f4e09`).
- **Cycle 38 — test curation**: 15 curated test files + perf budget gate,
  3 doc-intelligence failures fixed (`bbdb82f2`).
- **Cycle 36 — deploy hardening**: pre-check + post-check + blue-green scaffold +
  config validator + migration safety (`fdd7aec0`).
- **Cycle 35 — system cron + push routes**: `src/jobs/system-cron.js` wired
  (scrub-deleted-user-content @ 02:30 UTC, hard-delete-deleted-users @ 03:00 UTC);
  `/api/push` mounted (`40b310e3`).
- **Cycle 34 — integration suite**: consolidated user+org+webhook journey
  suite (`566742a3`).
- **Cycle 33 — ops**: alerting + shutdown registry + SLO tracker + telemetry
  error endpoint (`e7c5f8d1`).
- **Cycle 32 — cache layer**: write-behind + query dedup + AI response cache +
  SWR (`7749c240`).
- **Cycle 31 — privacy / GDPR**: PII masker + GDPR export redact + content scrub +
  legal endpoints (`2c3eaf26`).
- **Cycle 30 — AI failover**: failover policy + model router + token budget +
  SSE improvements (`62e69819`). NB: `resolveWithFallback` not yet wired into
  streaming inner loop — tracked separately.

### Changed
- **Cycle 35**: `/api/ai/generate` now invokes `enforceOrgQuotaSafe` (lazy require
  + try/catch wrapper) for org-scoped requests. Personal usage path unchanged.
- **Cycle 35**: Lint ratchet `--max-warnings 56 → 50` (-6). Captured
  `react-hooks/exhaustive-deps` ref in `components/elevenlabs-interface.tsx`.
- **Cycle 37 → 31-32**: Lint ratchet successive tightenings; lib/ `any` cleanup
  (`6d3116cf`).
- **Cycle 38**: TypeScript build perf — exclude generated artifacts; xlsx
  bibliography path replaced with exceljs.

### Fixed
- **Cycle 38**: 3 doc-intelligence test failures (parser timing + classifier
  edge cases).
- **Cycle 35**: `lastActiveAt` write path verified through write-behind cache in
  `middleware/auth.js`; query-dedup confirmed consumed on auth lookups.

### Security
- **Cycle 37 — xlsx removal**: `chore(deps): replace xlsx with exceljs (security)
  + safe minor bumps` (`74006d09`). Eliminates the unmaintained `xlsx`
  (CVE-affected: prototype pollution + ReDoS) from the dependency tree. Bibliography
  attachments now use `exceljs`.
- **Cycle 37 — audit fix**: `npm audit fix` non-breaking — 14 vulnerabilities
  resolved (`e19cbeda`).
- **Cycle 31 — PII / GDPR**: structured PII masker invoked on GDPR export,
  content scrub on hard delete, legal endpoints (`/api/legal/*`) for ToS / DPA /
  privacy.
- **Cycle 17 → 31 — security hardening cumulative**: CSRF, session fingerprint
  binding, strict CSP, granular audit log, helmet, JWT aud/iss validation.

### Deprecated / Removed
- **`xlsx` (SheetJS community build)** — removed in cycle 37. Replaced with
  `exceljs`. Any downstream code that still `require('xlsx')` will fail loudly
  — migrate to `lib/xlsx-compat` or use exceljs directly.

### Deferred
- `failover-policy.resolveWithFallback` (cycle 30) still not wired into the
  streaming inner loop in `/api/ai/generate` — needs SSE-state-sharing across
  providers and mid-stream restart. Tracked for a focused cycle.

## [Cycle 35] — 2026-05-19

### Added
- `src/jobs/system-cron.js` — internal cron registry wired into `backend/index.js`. Runs `scrub-deleted-user-content` daily at 02:30 UTC and `hard-delete-deleted-users` daily at 03:00 UTC (cycles 14 + 29 finally wired). Disabled in `NODE_ENV=test` and honoured by `SYSTEM_CRON_ENABLED=false`. Tests: `backend/tests/system-cron.test.js`.
- `/api/push` routes (cycle 22) now auto-mounted in `backend/index.js`.

### Changed
- `/api/ai/generate` now invokes `enforceOrgQuotaSafe` (lazy require + try/catch wrapper) so an org-scoped request gets quota-checked / increments the org counter / supports refund(). Personal usage path is unchanged (middleware is a no-op without org context).
- Lint ratchet `next lint --max-warnings 56 → 50` (-6). Fixed legitimate `react-hooks/exhaustive-deps` warning in `components/elevenlabs-interface.tsx` by capturing the audio ref at effect-setup time (React-recommended pattern).

### Deferred
- `failover-policy.resolveWithFallback` (cycle 28) is **not yet** wired into the streaming inner loop in `/api/ai/generate`. Doing so safely requires teaching the fallback flow how to share SSE state between providers and how to mid-stream restart a partial response — too high-risk to land in a cleanup cycle. Tracked for a focused cycle.

### Verified
- `lastActiveAt` field exists (`prisma/schema.prisma` line 58) and is written via the write-behind cache in `middleware/auth.js`.
- Query-dedup (`utils/query-dedup.js`) is consumed by `middleware/auth.js` on authenticated lookups.

## [Cycle 20] — 2026-05-19

### Added
- E2E happy-path smoke (`e2e/happy-path.spec.ts`) — register → chat → logout, fully `page.route('/api/**')`-mocked so it runs without a backend.
- Vitest snapshot tests for critical UI: `LongOperationIndicator` (5 s + 35 s elapsed states), `KeyboardShortcutsModal` (open + closed), `ErrorBoundary` (default fallback).
- Property-based tests with `fast-check` covering `utils/bigint-serializer.js` (round-trip + recursive walk), `services/rag/bm25.js` (non-negative scores, monotonicity in TF, single-doc match) and `utils/session-fingerprint.js` (determinism, discrimination, /24 collapse).

### Changed
- `playwright_smoke` CI step now runs with `--reporter=list` and uploads `playwright-report/` as an artifact on failure (7-day retention).

## [Cycle 19] — 2026-05-19

### Added
- Zod schemas + `validate` middleware + AI response contracts with codegen pipeline.

## [Cycle 18] — 2026-05-19

### Added
- Hybrid retrieval (vector + BM25) with MMR diversify, cost tracker, anomaly detector.

## [Cycle 17] — 2026-05-19

### Added
- CSRF protection, session fingerprint binding, strict CSP, and granular audit log entries.

## [Cycle 16] — 2026-05-19

### Added
- Developer-experience tooling: dev scripts, AsyncLocalStorage-backed structured logger, feature-flags scaffold.

## [Cycle 15] — 2026-05-19

### Added
- Operations test suites: chaos suite, SSE memory-leak test, autocannon load profile, nightly DB backup workflow.

## [Cycle 14] — 2026-05-19

### Added
- Data lifecycle: soft-delete framework, GDPR export/delete endpoints, audit log wiring across mutators.

## [Cycle 13] — 2026-05-19

### Changed
- CI: dependency caching, 4-shard backend tests, c8 coverage reports, secret-scan pre-commit hook.

## [Cycle 12] — 2026-05-19

### Added
- API documentation mirror (`openapi.json`), Swagger UI at `/api/docs`, contract tests.

## [Cycle 11] — 2026-05-19

### Added
- Infrastructure: i18n locale toggle, service-worker scaffold, analytics event taxonomy.

## [Unreleased] — Production Hardening Sprint (2026-05-04)

### 🧪 Frontend Testing (Vitest)
- **Vitest suite added**: 22 unit tests across 4 test files
  - `ErrorBoundary`: 8 tests — renders fallback, custom fallback, reset, analytics, no-message error, onError callback
  - `ProviderErrorBoundary`: 6 tests — renders fallback, reset, error message, console logging
  - `ApiClient`: 6 tests — 4xx rejection, 5xx retry, network retry, exhaustion, auth headers, 204 handling
  - `Token Refresh`: 2 tests — refresh on 401, single refresh for concurrent requests
- **Test infrastructure**: Vitest config with oxc disabled → esbuild for JSX, jsdom environment, path aliases
- **Scripts**: `test:unit`, `test:unit:watch`, `test:all` in package.json
- **Vitest config**: Fixed `oxc: { jsx: 'automatic' }` to handle JSX transformation without modifying the project tsconfig (which Next.js owns)
- **Total**: 30 unit tests across 5 test files — all passing

### 🔄 Token Refresh / Session Recovery
- **`tests/lib/refresh-token.test.ts`**: 2 tests covering 401 auto-refresh and concurrent request deduplication

### 📦 Request Queue
- **`lib/request-queue.ts`**: Request queue for offline resilience — queues fetch requests when backend is unreachable and replays them on reconnection
  - Promise-based `enqueue()` with immediate resolution when online
  - Queue and replay when offline
  - Failed items don't block subsequent replays
  - `cancelAll()` to abort queued operations
  - Browser online/offline event integration
  - Singleton pattern with subscriber notifications
- **`tests/lib/request-queue.test.ts`**: 8 tests covering queue behavior, replay order, failure handling, cancel, and no-double-replay

### 🔌 Connection Status Indicator
- **`components/connection-status.tsx`**: Floating badge showing backend connectivity
  - Real-time health checks via HEAD `/api/health` every 30s (5s when offline)
  - Three states: online (latency), offline (pulse + WifiOff), checking (spinner)
  - Auto-refresh with toggle, click to re-check
  - Listens to browser `online` event
  - Integrated into `app-wrapper.tsx` — visible on all pages

### 🔄 Token Refresh / Session Recovery
- **`lib/api.ts`**: Added automatic JWT refresh on 401 responses
  - Single in-flight refresh — concurrent 401s share one refresh call
  - Refreshed token retries the original request without consuming a retry slot
  - On refresh failure, token is cleared to force re-login
  - Private `_tryRefresh()` method with `_refreshing` promise guard

### 🏥 Health Dashboard
- **`app/admin/health/page.tsx`**: Full health monitoring UI at `/admin/health`
  - Summary cards: total services, healthy, degraded, critical counts
  - Individual check cards: database, Redis, queue, process, model providers, Sentry, Langfuse, PostHog
  - Color-coded status badges: healthy (green), degraded (yellow), unhealthy (red), skipped (gray)
  - Expandable JSON details per check
  - Auto-refresh every 30s with toggle
  - Error state with retry button
  - Spanish UI labels
- **`components/admin-sidebar.tsx`**: Added "Health" nav item with Heart icon

### 💾 Pending Messages — Resilient Sends
- **`lib/pending-messages.ts`**: Persists outgoing message payloads to localStorage before sending
  - `save(content, chatId, fileIds?, intent?)` — stores draft before the first attempt
  - `clear(chatId)` — removes on successful delivery
  - `getAll()` / `getForChat(chatId)` — load pending messages for retry
  - `retryAll(sendFn)` — replay all pending messages in order
  - `subscribeOnlineRetry(sendFn)` — auto-retry when browser comes online
  - Max 3 attempts per message, auto-cleanup after max
  - Degrades gracefully if localStorage is unavailable
- **`lib/chat-context-integrated.tsx`**: Integrated pending messages into `addMessage`
  - Saves message to localStorage BEFORE any API call (survives page crash)
  - Clears on successful delivery (sync intents + streaming completion)
  - Stays in storage on error — retried later on reconnect
  - `useEffect` in `ChatProvider` retries all pending on user login
- **`tests/lib/pending-messages.test.ts`**: 10 tests covering save, clear, retry, max attempts, partial failures, localStorage unavailability

### 📝 Documentation
- **`CONTRIBUTING.md`**: 3KB contribution guide — setup, structure, tests, conventions, Docker usage

### 🔐 Security
- **Startup validator**: Validates all critical env vars at boot — blocks startup on placeholder JWT/SESSION secrets, warns on low-entropy keys and unusual API key formats
- **express-async-errors**: Installed and wired in `index.js` — all async route rejections now properly forwarded to Express error handler instead of becoming unhandled rejections
- **Async handler utility**: `src/utils/async-handler.js` — wrapper for async routes that propagates errors to Express `next()`
- **Secrets generator**: `scripts/generate-secrets.sh` — generates cryptographically strong 64-char hex secrets for JWT, session, and encryption keys
- **`.env.example` overhaul**: Root + backend examples cleaned up, secrets marked with clear `⚠️ CHANGE THESE` warnings, docker-compose vars included
- **Environment reference**: Comprehensive `docs/operations/ENVIRONMENT.md` — documents every env var with descriptions, defaults, and notes

### 🐳 Docker & Deployment
- **Multi-stage Dockerfiles**: Both backend (`backend/Dockerfile`) and frontend (`Dockerfile`) rewritten to use multi-stage builds with non-root user and `HEALTHCHECK`
- **Production docker-compose**: `docker-compose.prod.yml` — standalone production config with resource limits, health checks, DB/Redis persistence, proper secrets handling
- **Dev docker-compose override**: `docker-compose.override.yml` — hot-reload with volume mounts, debug ports, dev images
- **Dev Dockerfiles**: `Dockerfile.dev` (frontend) + `backend/Dockerfile.dev` (backend) — lightweight images for development
- **PM2 ecosystem**: `backend/ecosystem.config.js` — process management with auto-restart, log rotation, memory limits, graceful shutdown
- **CI Docker build**: `.github/workflows/ci.yml` now builds both images with BuildKit caching in CI
- **Pre-deployment check**: `scripts/deploy-check.sh` — validates .env, secrets, Dockerfiles, error boundaries, gitignore before deploy

### 🛡️ Resilience & Error Recovery
- **Database connection retry**: `src/config/database.js` — exponential backoff on initial connect (configurable via `DB_CONNECT_RETRIES`, `DB_RETRY_BASE_DELAY_MS`)
- **Database operation retry**: `src/utils/db-retry-middleware.js` — wraps Prisma operations with transparent retry on transient errors (connection drops, pool timeout, DB restart)
- **Process event handlers**: `index.js` — `unhandledRejection` + `uncaughtException` handlers that log the error gracefully before exiting
- **Health check caching**: `/health` + `/health/ready` results cached for `HEALTH_CACHE_TTL_MS` (default 5s) to prevent DB hammering from monitoring systems
- **API client resilience**: `lib/api.ts` — transparent retry with exponential backoff, request timeout via AbortController, 4xx/5xx distinction
- **Auth/session login resilience**: Startup checks validate all auth env vars

### 🎨 Frontend Error Boundaries
- **`app/error.tsx`**: Route-level error boundary with recovery UI and error details
- **`app/global-error.tsx`**: Root-level error boundary (catches layout crashes)
- **`app/not-found.tsx`**: Custom 404 page
- **`app/loading.tsx`**: Suspense loading state
- **Provider error isolation**: `components/app-wrapper.tsx` now wraps each provider (`BackgroundStreams`, `ChatProvider`, `ArtifactPanel`) with individual `ErrorBoundary` guards — a crash in one doesn't cascade
- **Layout error boundary**: `app/layout.tsx` wraps the entire provider tree (Auth, Settings, AppWrapper) with a fallback UI and "Recargar página" / "Reintentar" buttons
- **ProviderErrorBoundary**: `components/provider-error-boundary.tsx` — dedicated class component for provider-level crash recovery

### 📋 Operations
- **Production checklist**: `docs/operations/PRODUCTION_CHECKLIST.md` — step-by-step deployment guide with pre-flight checks, monitoring setup, backup strategy
- **Architecture docs**: `docs/architecture/ARCHITECTURE.md` — system overview with component descriptions, data flow, decision records
- **Environment reference**: `docs/operations/ENVIRONMENT.md` — complete env vars reference (100+ variables documented)
- **DB backup script**: `scripts/backup-db.sh` — automated PostgreSQL backup with rotation, integrity checks, and latest symlink
- **Sentry source maps**: `scripts/upload-sentry-sourcemaps.sh` — upload source maps after production build for readable stack traces
- **Migration helper**: `backend/prisma/migrate.sh` (if used) — run Prisma migrations with health check

### ⚙️ Configuration
- **Next.js config**: `next.config.mjs` — `output: 'standalone'`, security headers (CSP, HSTS, X-Frame-Options, etc.), strict mode, output file tracing
- **Security headers**: Content-Security-Policy, Strict-Transport-Security, X-Content-Type-Options, Referrer-Policy, Permissions-Policy
- **Docker Compose**: All services now include healthchecks, resource limits, restart policies, and structured logging

### 📦 Dependencies
- Added `express-async-errors` (backend) — safe async error handling

### 🗺️ Files Created/Modified

```
# New files:
  Dockerfile                          # Multi-stage frontend build
  Dockerfile.dev                      # Frontend dev image
  docker-compose.override.yml         # Dev hot-reload overrides
  docker-compose.prod.yml             # Production compose
  app/error.tsx                       # Route-level error boundary
  app/global-error.tsx                # Root error boundary
  app/not-found.tsx                   # 404 page
  app/loading.tsx                     # Loading state
  backend/Dockerfile.dev              # Backend dev image
  backend/ecosystem.config.js         # PM2 process manager
  backend/src/utils/async-handler.js  # Async route wrapper
  backend/src/utils/db-retry-middleware.js  # DB retry middleware
  components/provider-error-boundary.tsx  # Provider crash isolation
  scripts/generate-secrets.sh         # Secret key generator
  scripts/backup-db.sh                # DB backup automation
  scripts/deploy-check.sh             # Pre-deployment validator
  scripts/upload-sentry-sourcemaps.sh # Sentry source maps upload
  docs/architecture/ARCHITECTURE.md   # System architecture
  docs/operations/PRODUCTION_CHECKLIST.md  # Deployment guide
  docs/operations/ENVIRONMENT.md      # Env vars reference
  CHANGELOG.md                        # This file

# Modified files:
  .env.example                        # Cleaned up, security warnings
  backend/.env.example                # Added HEALTH_CACHE_TTL_MS
  backend/index.js                    # express-async-errors, health cache, process handlers
  backend/src/config/database.js      # Retry logic on connect, pool config
  backend/src/utils/startup-validator.js  # DB retry config checks
  lib/api.ts                          # Retry + timeout + AbortController
  components/app-wrapper.tsx          # Provider error isolation
  app/layout.tsx                      # Error boundary around providers
  .github/workflows/ci.yml           # Docker build job
  next.config.mjs                     # Security headers, standalone output
```
