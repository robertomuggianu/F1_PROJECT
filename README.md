# F1 Project

Progetto personale Python per recuperare dati di Formula 1 da API pubbliche e mostrarli in una piccola interfaccia grafica desktop.

## Obiettivo MVP

- leggere i dati dell'ultima sessione disponibile;
- mostrare informazioni principali della sessione;
- visualizzare una classifica live semplificata dei piloti;
- aggiornare i dati manualmente o in automatico.

## Stack iniziale

- Python 3.11+
- libreria standard `urllib` per le chiamate HTTP
- `tkinter` per la GUI desktop
- API pubblica OpenF1 come sorgente dati iniziale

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
  gui.py
  main.py
  models.py
  service.py
tests/
  test_service.py
```

## Evoluzioni utili

- caching locale delle risposte API;
- grafici tempi giro;
- selezione meeting/sessione;
- esportazione dati in CSV o JSON;
- eventuale frontend web in una fase successiva.
