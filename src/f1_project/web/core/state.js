export const endpointCatalog = {
  car_data:{label:'Car Data',desc:'Telemetria campionata a circa 3,7 Hz: velocità, RPM, marcia, acceleratore, freno e DRS.',fields:['session_key','driver_number','date','speed','rpm','n_gear','throttle','brake','drs']},
  championship_drivers:{label:'Campionato piloti',desc:'Posizioni e punti del mondiale piloti prima e dopo la gara (beta).',fields:['session_key','driver_number','position_current','position_start','points_current','points_start']},
  championship_teams:{label:'Campionato team',desc:'Posizioni e punti del mondiale costruttori prima e dopo la gara (beta).',fields:['session_key','team_name','position_current','position_start','points_current','points_start']},
  drivers:{label:'Piloti',desc:'Anagrafica, numero, acronimo, team, colore e ritratto dei piloti.',fields:['session_key','meeting_key','driver_number','full_name','team_name','name_acronym']},
  intervals:{label:'Intervalli',desc:'Distacco dal pilota precedente e dal leader, aggiornato durante la gara.',fields:['session_key','driver_number','date','interval','gap_to_leader']},
  laps:{label:'Giri',desc:'Tempi giro, settori, microsettori, speed trap e informazioni pit-out.',fields:['session_key','driver_number','lap_number','lap_duration','date_start','is_pit_out_lap']},
  location:{label:'Posizione GPS',desc:'Coordinate X/Y/Z delle monoposto sul circuito, campionate a circa 3,7 Hz.',fields:['session_key','driver_number','date','x','y','z']},
  meetings:{label:'Meeting',desc:'Calendario GP, circuiti, località, bandiere e date del weekend.',fields:['year','meeting_key','country_name','location','circuit_short_name','date_start']},
  overtakes:{label:'Sorpassi',desc:'Cambi di posizione tra pilota sorpassante e sorpassato durante la gara.',fields:['session_key','overtaking_driver_number','overtaken_driver_number','position','date']},
  pit:{label:'Pit Stop',desc:'Passaggi in pit lane, giro, tempo di sosta e durata complessiva.',fields:['session_key','driver_number','lap_number','stop_duration','lane_duration','date']},
  position:{label:'Posizioni',desc:'Cronologia delle posizioni occupate da ogni pilota.',fields:['session_key','driver_number','position','date']},
  race_control:{label:'Race Control',desc:'Bandiere, incidenti, penalità, Safety Car e messaggi della direzione gara.',fields:['session_key','date','category','flag','scope','driver_number','message']},
  sessions:{label:'Sessioni',desc:'Prove, qualifiche, sprint e gare con date, tipo e riferimenti al meeting.',fields:['year','meeting_key','session_key','session_name','session_type','date_start']},
  session_result:{label:'Risultati',desc:'Classifica ufficiale, durata, gap, giri completati e stato finale.',fields:['session_key','driver_number','position','duration','gap_to_leader','number_of_laps','dnf','dns','dsq']},
  starting_grid:{label:'Griglia',desc:'Posizione in griglia e tempo di qualifica per la gara.',fields:['session_key','driver_number','position','lap_duration']},
  stints:{label:'Stint',desc:'Sequenze su una mescola: giri iniziale/finale e anzianità pneumatico.',fields:['session_key','driver_number','stint_number','compound','lap_start','lap_end','tyre_age_at_start']},
  team_radio:{label:'Team Radio',desc:'Selezione delle comunicazioni radio pubblicate con link all’audio.',fields:['session_key','driver_number','date','recording_url']},
  weather:{label:'Meteo',desc:'Temperatura aria/pista, umidità, pressione, pioggia e vento.',fields:['session_key','date','air_temperature','track_temperature','humidity','pressure','rainfall','wind_speed','wind_direction']}
};

export const state={year:new Date().getFullYear(),meetings:[],sessions:[],meeting:null,session:null,drivers:[],driverMap:new Map(),core:{},explorerData:[],explorerEndpoint:'laps',tv:{timer:null,refreshing:false,updated:null},battle:{timer:null,refreshing:false,selected:null,updated:null},comparison:{loading:false,requestId:0},story:{timer:null,refreshing:false,filter:'all',updated:null,events:[]},strategy:{sessionKey:null},focus:{timer:null,refreshing:false,updated:null},prediction:{loadedKey:null},radio:{sessionKey:null,data:[],selected:null,loading:false,pendingReplayTime:null},map:{requestId:0,sessionKey:null,shapeRaw:[],shape:[],samples:new Map(),projection:null,start:0,end:0,startedAt:0,frame:null,live:false,refreshing:false,battles:[],follow:'all',positions:new Map(),replay:{playing:false,speed:1,playhead:0,start:0,end:0,lastFrame:0,loadedThrough:0,loading:false,chunkId:0,lastInsightSecond:-1}}};

