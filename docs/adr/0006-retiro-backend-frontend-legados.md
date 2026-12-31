# ADR 0006: La aplicación es el servicio Next.js de este repositorio

- Estado: aceptado

## Contexto

Tread corre como una aplicación Next.js. Investigación, el panel y las rutas públicas viven en este repositorio. No hay un backend ni un frontend separados que haya que desplegar junto a ella.

## Decisión

- Servir el panel, los estudios y las APIs desde la misma aplicación Next.js.
- No incluir un servicio Python ni un frontend estático aparte.

## Alternativas

Separar investigación en otro proceso. Se descartó porque el contrato vigente ya está en las rutas de esta aplicación.

## Consecuencias

- Un despliegue de esta aplicación basta para operar Tread.
- Las migraciones SQL de `db/migrations` siguen siendo un paso previo al arranque.
