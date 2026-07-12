# F1 Pulse — OpenF1 Dashboard

Dashboard web locale per esplorare in modo visuale tutte le API ufficialmente documentate da OpenF1.

## Funzioni

- Race Hub con classifica, gomme, pit stop, meteo, direzione gara e giro veloce;
- calendario e selezione di meeting/sessione;
- telemetria e confronto piloti;
- classifiche campionato piloti e costruttori;
- Data Explorer per tutti i 18 endpoint OpenF1, filtri avanzati e download JSON/CSV;
- supporto a token OpenF1 per i dati live a pagamento.

## Stack iniziale

- Python 3.11+
- libreria standard `urllib` per le chiamate HTTP
- server HTTP locale basato sulla libreria standard;
- frontend HTML/CSS/JavaScript responsive;
- proxy sicuro verso `https://api.openf1.org/v1`.

## Avvio

```bash
python -m venv .venv
.venv\Scripts\activate
pip install -e .[dev]
python -m f1_project.main
```

In alternativa, dopo l'installazione:

```bash
f1-dashboard
```

## Struttura

```text
src/f1_project/
  api.py
  web_server.py
  web/
    index.html
    styles.css
    app.js
  main.py
  models.py
  service.py
tests/
  test_service.py
```

La pagina si apre su `http://127.0.0.1:8765`. I dati storici dal 2023 sono accessibili senza autenticazione. Per il live inserisci il token nella finestra Impostazioni oppure imposta `OPENF1_TOKEN` nell'ambiente.
