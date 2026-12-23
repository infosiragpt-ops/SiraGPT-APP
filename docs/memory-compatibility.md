# Compatibilidad de memoria en PostgreSQL

La tabla `user_memories` contiene preferencias editables y turnos indexados de conversaciones. Al guardar una preferencia, importar notas antiguas o crear una entrada consolidada, la aplicación envía un UUID v4 explícito. Las columnas de tipo `text` y `uuid` aceptan esa representación. Este cambio mantiene el valor predeterminado del esquema Prisma y no requiere una migración.

Una corrección o una repetición de la misma alta conserva el identificador de la entrada existente. Deshacer una consolidación recupera los identificadores originales, incluidos los CUID de las tablas de texto. Los turnos con vector siguen generando el identificador en PostgreSQL.

## Condiciones de compatibilidad

| Comprobación | Efecto |
| --- | --- |
| `id` de `user_memories` y `memory_id` de `user_memory_embeddings` | Las dos columnas deben permitir la relación existente. Las migraciones históricas utilizan UUID. El esquema Prisma admite identificadores de texto. |
| Clave única de `user_id` y `content_hash` | Impide dos altas del mismo contenido para la misma cuenta durante escrituras simultáneas. |
| `embedding` de `user_memories` | El servicio reconoce `vector(1024)` y `vector(1536)`. Una nota escrita a mano puede carecer de vector. Para guardarla o retirar un vector obsoleto al corregir el texto, la columna debe admitir `NULL`. |
| Columna `embedding NOT NULL` | El identificador UUID por sí solo no resuelve esta restricción. Si existe, no dar por compatible la escritura de notas sin vector. Cualquier cambio de la tabla requiere una revisión independiente. |

La [consulta del catálogo](../scripts/workspace-qa/fixtures/memory-preflight.sql) del ensayo comprueba tipos, nulabilidad y clave única. El [ajuste de nulabilidad de prueba](../scripts/workspace-qa/fixtures/memory-allow-plain-facts.sql) se usa exclusivamente en la base desechable del ensayo. El arranque del producto no ejecuta estos archivos. Ninguna prueba establece qué restricciones hay en un entorno remoto.

## Verificación local

La prueba con almacenamiento simulado comprueba qué identificadores se envían antes de que Prisma pueda usar un valor predeterminado. Incluye importación, deduplicación, consolidación y recuperación de una nota antigua.

```sh
node --test --test-concurrency=1 backend/tests/memory-explicit-identifiers.test.js
```

Desde la raíz, en Linux con usuario sin privilegios, `initdb`, `pg_ctl`, PostgreSQL, pgvector y un cliente Prisma compatible con el esquema del repositorio, se pueden ejecutar estos grupos.

```sh
node scripts/workspace-qa/check.cjs postgres
node scripts/workspace-qa/check.cjs postgres-current
```

El primero requiere también `pgcrypto`. Ejecuta cinco migraciones históricas sobre una base nueva y crea otra base con columnas de texto. En la tabla histórica comprueba primero que PostgreSQL rechaza una nota sin vector pese a recibir un UUID válido. Después ensaya la nulabilidad, la reversión y la conservación de vectores existentes. El segundo grupo solo ejercita la variante de texto y el control negativo de estructura desconocida. Ambos usan el índice y el disparador de búsqueda de la migración de mensajes. Cada ejecución crea un clúster sin escucha TCP, comprueba el socket y el nombre de la base, y lo retira al terminar.

Por defecto se utiliza el cliente del backend. Para las pruebas, `SIRA_QA_PRISMA_DIR` puede señalar un directorio absoluto de confianza con `@prisma/client` generado con `engineType = "client"` desde el mismo esquema y `@prisma/adapter-pg` de la misma versión. El diagnóstico indica qué cliente se utilizó.

Se usan textos y vectores ficticios. PostgreSQL ejecuta las transacciones, las restricciones, la búsqueda de texto, las consultas de similitud y la consolidación concurrente desde dos conexiones. La prueba no mide la calidad del modelo de vectores ni la propagación del borrado entre servidores independientes.
