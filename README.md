# F1 Pulse — OpenF1 Dashboard

Dashboard web locale per esplorare i dati OpenF1: Race Hub, telemetria, confronto piloti, strategia, radio, classifiche e Data Explorer.

## Requisiti e installazione

- Python 3.11 o successivo;
- nessuna dipendenza runtime esterna;
- `pytest` disponibile con l'extra `dev`.

Windows PowerShell:

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
f1-dashboard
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
tests/
  test_api.py
  test_proxy.py
  test_service.py
  test_web_smoke.py
```

La vista principale usa `GET /api/session?session_key=...`, che aggrega in parallelo le risorse necessarie. Le richieste OpenF1 riuscite sono memorizzate in una cache TTL/LRU in memoria. Richieste simultanee identiche vengono unite; richieste diverse restano concorrenti e non passano da un lock globale.

Il proxy restituisce errori JSON strutturati:

```json
{"error":{"code":"rate_limit","message":"Limite richieste OpenF1 raggiunto.","retry_after":"7"}}
```

I codici applicativi principali sono `rate_limit`, `connection_error`, `upstream_error`, `invalid_request` e `unsupported_endpoint`. Una risposta valida ma vuota resta distinta da un errore HTTP e il frontend la presenta come assenza di dati.

## Test

```bash
python -m pytest -q
```

La suite copre trasformazioni di servizio, errori API, cache e scadenza, assenza di serializzazione globale, aggregazione backend e smoke test del frontend servito via HTTP.

## Packaging

Il progetto usa il layout `src/` e dichiara esplicitamente HTML, CSS e moduli JavaScript come package data. Per produrre un wheel locale:

```bash
python -m pip wheel . --no-deps --no-build-isolation
```
