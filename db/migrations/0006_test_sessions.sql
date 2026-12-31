-- Distinguir las sesiones que genera el propio agente al
-- probar un prototipo (QA contra producción) de las de participantes reales, para que
-- no infle las métricas ni ensucie el heatmap. tracker.js la manda cuando la URL del
-- prototipo lleva ?test=1.

alter table analytics.sessions
  add column is_test boolean not null default false;
