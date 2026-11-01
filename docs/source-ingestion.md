# Análisis de solicitudes y fuentes

## Experiencia

El usuario describe lo que quiere entender. Adjuntar documentos o pegar enlaces es opcional. Antes de enviar, la interfaz explica que la solicitud y las fuentes elegidas serán procesadas por OpenAI y pide consentimiento explícito. Tras el análisis, DirectorIA muestra un resumen breve, el enfoque audiovisual y la idea central para revisión antes de revelar el storyboard.

## Flujo técnico

`directoria-mejorado.html` llama a un servidor Node local (`server.mjs`) en `127.0.0.1`. El navegador nunca recibe la clave. El servidor valida el consentimiento, las extensiones, tamaños y enlaces, y crea una petición a la Responses API. Documentos se envían como archivos de entrada; si hay enlaces, se habilita la búsqueda web. Las URLs no se descargan arbitrariamente desde el servidor. La respuesta usa un esquema JSON y el servidor verifica que las escenas sean exactamente 0–5, 5–12, 12–20, 20–25 y 25–30 segundos antes de entregarlas a la interfaz.

El acceso por enlaces depende de la búsqueda web y de la accesibilidad pública de cada página. Videos sin transcripción accesible pueden no ser analizables. La interfaz presenta las advertencias/citas que devuelve la herramienta y no inventa acceso a fuentes.

## Privacidad y costo

El usuario debe consentir antes de enviar. El prompt, los archivos seleccionados y los enlaces se envían a OpenAI. El servidor no escribe esos datos en disco ni los incluye en logs; la API se invoca solo tras enviar el formulario. OpenAI puede cobrar por modelo, tokens y búsqueda web según la cuenta y el uso. `store: false` solicita no guardar la respuesta en la API, pero no sustituye la política de privacidad del proveedor ni la configuración de retención aplicable a la cuenta.

Límites de esta implementación: hasta 4 archivos y 15 MB total, y hasta 3 enlaces. PDF, DOC, DOCX, RTF, TXT y Markdown están permitidos. Las imágenes integradas en documentos de Office podrían no estar disponibles como contenido visual para el análisis.

## Proveedores y renderizado

OpenAI está encapsulado detrás del endpoint local `/api/explain`. Runway Dev está aislado en `src/lib/runway-provider.mjs`; el servidor orquesta `/api/render` y conserva el storyboard como contrato de entrada. La clave `RUNWAYML_API_SECRET` solo se lee en Node desde `.env`; nunca se devuelve al navegador. Para cambiar de proveedor, sustituye el adaptador conservando las rutas y la validación del resultado.

El render solo se inicia mediante un botón aparte, con confirmación expresa del costo. Antes de enviar la tarea, el servidor comprueba que `FFMPEG_PATH` o `ffmpeg` en `PATH` estén disponibles; si falta FFmpeg, devuelve un error antes de llamar a Runway y no se cobra una generación. Se usa `kling_4`, `duration: 30` y el formato 720p que el usuario selecciona. El servidor valida las cinco franjas contiguas, construye una indicación visual original y consulta la tarea de Runway cada cinco segundos. Al completarse, descarga inmediatamente la URL efímera del proveedor. Si el MP4 se pasa hasta 0.5 segundos, FFmpeg lo re-encodea a H.264/AAC, 24 fps y un máximo de 720 cuadros. DirectorIA vuelve a leer la duración del contenedor y solo acepta una diferencia de hasta 1 ms respecto a 30.000 s. La conversión puede recomprimir ligeramente la imagen; una salida menor de 30 s o con un exceso mayor se rechaza. El archivo validado se conserva fuera del repositorio, en una carpeta temporal, por una hora; el estado del trabajo vive en memoria y desaparece al reiniciar el servidor.

El costo publicado consultado el 28 de octubre de 2026 para Kling 4 a 720p es 12.56 créditos por segundo durante la promoción hasta el 30 de noviembre de 2026 UTC, a $0.01 por crédito: aproximadamente $3.77 por una generación de 30 segundos, antes de impuestos. El precio de lista indicado después de la promoción es 15.7 créditos por segundo (aprox. $4.71 por 30 segundos). Runway Dev publica una compra mínima de $10. Un reintento vuelve a generar y puede volver a cobrar. La interfaz enseña el costo estimado y exige marcar una casilla justo antes de enviar cada tarea.

Limitación audiovisual: Kling 4 produce audio nativo, pero no ofrece en este flujo una voz en off textual exacta. DirectorIA pide sonido ambiental sin diálogo para evitar fingir que coincide con el guion. El SRT descargable conserva la narración revisada por separado y no se incrusta ni se sincroniza con el MP4. Las cinco escenas se usan para guiar una progresión en un único prompt, no como cortes exactos de edición. El servidor comprueba la duración del contenedor MP4 y solo entonces informa éxito; no verifica semánticamente el contenido de cada fotograma.

Una llamada exitosa a OpenAI solo confirma el storyboard. El video solo se marca renderizado si Runway reporta `SUCCEEDED`, devuelve un MP4 y la validación local confirma 30.000 s después del ajuste cuando sea necesario. El render se inicia mediante acción explícita del usuario; iniciar el servidor o analizar el storyboard no llama a Runway. Si Runway no produce un MP4 normalizable, el trabajo se marca fallido y no se presenta un video como completado.

Referencias de la API: [Responses API file inputs](https://developers.openai.com/api/docs/guides/file-inputs), [web search](https://developers.openai.com/api/docs/guides/tools-web-search) y [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs).

Referencias de Runway Dev: [Kling 4 y modelos disponibles](https://docs.dev.runwayml.com/guides/models/), [parámetros de entrada](https://docs.dev.runwayml.com/assets/inputs/), [precios](https://docs.dev.runwayml.com/guides/pricing/), [configuración de API y créditos](https://docs.dev.runwayml.com/guides/setup/) y [salidas efímeras](https://docs.dev.runwayml.com/assets/outputs/).
