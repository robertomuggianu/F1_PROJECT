from __future__ import annotations

import threading
import tkinter as tk
from tkinter import messagebox, ttk

from .api import OpenF1ConnectionError, OpenF1NoDataError
from .models import DashboardData
from .service import F1LiveService


class F1DashboardApp:
    AUTO_REFRESH_MS = 30_000

    def __init__(self, service: F1LiveService | None = None) -> None:
        self.service = service or F1LiveService()
        self.root = tk.Tk()
        self.root.title("F1 Live Dashboard")
        self.root.geometry("860x560")

        self.session_var = tk.StringVar(value="Sessione: caricamento...")
        self.meta_var = tk.StringVar(value="Meeting: -")
        self.weather_var = tk.StringVar(value="Meteo: -")
        self.status_var = tk.StringVar(value="Pronto")

        self._build_layout()
        self.root.after(150, self.refresh_data)
        self.root.after(self.AUTO_REFRESH_MS, self._schedule_auto_refresh)

    def run(self) -> None:
        self.root.mainloop()

    def _build_layout(self) -> None:
        container = ttk.Frame(self.root, padding=16)
        container.pack(fill=tk.BOTH, expand=True)

        ttk.Label(container, text="Dashboard Formula 1", font=("Segoe UI", 18, "bold")).pack(anchor="w")
        ttk.Label(container, textvariable=self.session_var, font=("Segoe UI", 12, "bold")).pack(anchor="w", pady=(8, 0))
        ttk.Label(container, textvariable=self.meta_var).pack(anchor="w", pady=(4, 12))
        ttk.Label(container, textvariable=self.weather_var).pack(anchor="w", pady=(0, 12))

        controls = ttk.Frame(container)
        controls.pack(fill=tk.X, pady=(0, 12))
        ttk.Button(controls, text="Aggiorna dati", command=self.refresh_data).pack(side=tk.LEFT)
        ttk.Label(controls, textvariable=self.status_var).pack(side=tk.RIGHT)

        columns = ("position", "number", "driver", "team", "gap")
        self.tree = ttk.Treeview(container, columns=columns, show="headings", height=18)
        self.tree.heading("position", text="Pos")
        self.tree.heading("number", text="#")
        self.tree.heading("driver", text="Pilota")
        self.tree.heading("team", text="Team")
        self.tree.heading("gap", text="Gap")

        self.tree.column("position", width=60, anchor=tk.CENTER)
        self.tree.column("number", width=60, anchor=tk.CENTER)
        self.tree.column("driver", width=220)
        self.tree.column("team", width=220)
        self.tree.column("gap", width=100, anchor=tk.CENTER)
        self.tree.pack(fill=tk.BOTH, expand=True)

    def refresh_data(self) -> None:
        self.status_var.set("Aggiornamento in corso...")
        thread = threading.Thread(target=self._load_data, daemon=True)
        thread.start()

    def _schedule_auto_refresh(self) -> None:
        self.refresh_data()
        self.root.after(self.AUTO_REFRESH_MS, self._schedule_auto_refresh)

    def _load_data(self) -> None:
        try:
            data = self.service.fetch_dashboard_data()
        except Exception as exc:  # pragma: no cover - GUI fallback
            self.root.after(0, lambda: self._show_error(exc))
            return

        self.root.after(0, lambda: self._render_data(data))

    def _render_data(self, data: DashboardData) -> None:
        session = data.session
        self.session_var.set(f"Sessione: {session.name} ({session.status})")
        self.meta_var.set(
            f"Meeting: {session.meeting_name} | {session.location}, {session.country_name} | Start: {session.date_start}"
        )

        weather = data.weather
        rainfall = "Si" if weather.rainfall else "No"
        self.weather_var.set(
            "Meteo: "
            f"aria {format_optional(weather.air_temperature)} C | "
            f"asfalto {format_optional(weather.track_temperature)} C | "
            f"umidita {format_optional(weather.humidity)}% | "
            f"pioggia {rainfall}"
        )

        for item in self.tree.get_children():
            self.tree.delete(item)

        for standing in data.standings:
            self.tree.insert(
                "",
                tk.END,
                values=(
                    standing.position,
                    standing.driver_number,
                    standing.full_name,
                    standing.team_name,
                    standing.gap_to_leader,
                ),
            )

        self.status_var.set("Ultimo aggiornamento completato")

    def _show_error(self, exc: Exception) -> None:
        if isinstance(exc, OpenF1NoDataError):
            self.status_var.set("Nessun dato disponibile")
            messagebox.showinfo("Nessun dato live", str(exc))
            return

        if isinstance(exc, OpenF1ConnectionError):
            self.status_var.set("Errore di connessione OpenF1")
            messagebox.showerror("Errore API", str(exc))
            return

        self.status_var.set("Errore nel recupero dati")
        messagebox.showerror("Errore API", str(exc))


def format_optional(value: float | None) -> str:
    if value is None:
        return "N/D"
    return f"{value:.1f}"
