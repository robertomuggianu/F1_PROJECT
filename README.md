# F1 Pulse — OpenF1 Dashboard

Dashboard web locale focalizzata su sette esperienze: Race Hub, Live Timing, Battle Tracker, Strategia & Pit, Driver Focus, Modalità TV e Race Replay.

## Funzione bandiera: Race Replay Studio

Race Replay Studio usa un unico playhead per coordinare:

- posizione delle monoposto e stato pista;
- telemetria del pilota seguito;
- Team Radio contestuali;
- sorpassi, pit stop, Race Control, meteo e nuovi giri veloci;
- momenti chiave automatici e bookmark personali persistenti per sessione.

La timeline permette di saltare direttamente a ogni evento. Il Director's Cut riunisce i momenti decisivi e quelli salvati dall'utente. Il confronto piloti include inoltre un ghost lap allineato sulla distanza percorsa stimata, con delta temporale navigabile lungo il giro.

## Requisiti e installazione

- Python 3.11 o successivo;
- `certifi` per la verifica HTTPS portabile anche con Python MSYS su Windows;
- `pytest` disponibile con l'extra `dev`.

Windows PowerShell:

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
f1-dashboard
```

Avvio rapido da **Prompt dei comandi (CMD)** per l'ambiente virtuale gia presente in questo progetto:

```bat
cd /d "C:\Users\Roberto\Desktop\F1 project" && .venv\bin\f1-dashboard.exe
```

macOS/Linux:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e '.[dev]'
f1-dashboard
```

La dashboard è disponibile su `http://127.0.0.1:8765`. Per cambiare host, porta o apertura automatica del browser, richiama `run_dashboard()` da Python con i parametri desiderati.

I dati storici sono accessibili senza autenticazione. Per il live inserisci il token nella finestra **Impostazioni** oppure definisci la variabile d'ambiente `OPENF1_TOKEN`. Il token inviato dal browser resta in `sessionStorage` ed è inoltrato soltanto al proxy locale.

## Architettura

```text
src/f1_project/
  api.py                 client OpenF1 usato dal servizio Python
  proxy.py               cache TTL, coalescing per chiave e aggregazioni
  web_server.py          server statico e API proxy locale
  service.py             trasformazioni del dominio
  main.py                entry point f1-dashboard
  web/
    index.html
    styles.css
    app.js                orchestrazione e viste
    core/
      api-client.js       trasporto, errori tipizzati e aggregazione
      state.js            stato applicativo e catalogo endpoint
      timeline.js         timeline, sync telemetria e ghost lap
tests/
  test_api.py
  test_proxy.py
  test_service.py
  test_timeline.mjs
  test_web_smoke.py
```

La vista principale usa `GET /api/session?session_key=...&resources=drivers,laps,...`, che aggrega in parallelo soltanto le risorse richieste. Race Hub parte con cinque risorse essenziali; i dati aggiuntivi vengono caricati una sola volta quando si apre una delle altre sei sezioni. Le richieste OpenF1 riuscite sono memorizzate in una cache TTL/LRU in memoria. Richieste simultanee identiche e risorse già in caricamento vengono unite; richieste diverse restano concorrenti e non passano da un lock globale.

Il proxy restituisce errori JSON strutturati:

```json
{"error":{"code":"rate_limit","message":"Limite richieste OpenF1 raggiunto.","retry_after":"7"}}
```

I codici applicativi principali sono `rate_limit`, `connection_error`, `upstream_error`, `invalid_request` e `unsupported_endpoint`. Una risposta valida ma vuota resta distinta da un errore HTTP e il frontend la presenta come assenza di dati.

## Rate limit e cache

Il piano gratuito OpenF1 consente fino a 3 richieste al secondo e 30 richieste al minuto. F1 Pulse protegge automaticamente il caricamento con:

- due finestre scorrevoli indipendenti, configurate prudentemente a 2 richieste/secondo e 27 richieste/minuto per l'accesso gratuito;
- nessuna raffica iniziale capace di superare il limite del primo minuto;
- retry singolo conforme all'header `Retry-After`;
- cache di 6 ore per le sessioni storiche e cache breve per quelle live;
- caricamento progressivo per vista, senza scaricare endpoint non utilizzati;
- refresh live mirati: 2 risorse per Battle Tracker e Driver Focus, 4 per Modalità TV;
- fallback su dati stale quando OpenF1 risponde con HTTP 429;
- cache persistente in `%LOCALAPPDATA%\F1Pulse\cache\openf1` su Windows.

Il primo caricamento di una sessione non ancora in cache può quindi richiedere alcuni secondi: è intenzionale e impedisce di saturare l'API. I caricamenti successivi della stessa sessione sono serviti dalla cache. Un token OpenF1 configurato nelle Impostazioni usa un limite di ammissione più rapido.

Riferimento: [limiti e accesso OpenF1](https://openf1.org/).

## Test

```bash
python -m pytest -q
node --test tests/test_timeline.mjs
```

Le suite coprono trasformazioni di servizio, errori API, cache persistente e stale, pacing delle richieste, retry dei 429, assenza di serializzazione globale, aggregazione backend, smoke test HTTP, ordinamento della timeline, interpolazione telemetria e allineamento del ghost lap.

## Packaging

Il progetto usa il layout `src/` e dichiara esplicitamente HTML, CSS e moduli JavaScript come package data. Per produrre un wheel locale:

```bash
python -m pip wheel . --no-deps --no-build-isolation
```
