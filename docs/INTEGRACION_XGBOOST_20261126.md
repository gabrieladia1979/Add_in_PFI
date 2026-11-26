# Add-in y XGBoost reentrenado — 26/11/2026

Trabajo en la rama existente `hybrid-aws-pilot`. La rama `entrega` no se modifica.
Antes de trasladar los cambios se respaldaron ambos diffs; el título previamente
cambiado a PhishARG Hybrid se conserva para el modo Hybrid y ahora refleja el motor
seleccionado en cada compilación.

## Selección explícita

| Compilación | Motor por defecto | Endpoint |
|---|---|---|
| Desarrollo: `npm start` | XGBoost | `/api/v1/analyze` |
| Desarrollo: `npm run start:hybrid` | Hybrid | `/api/v1/analyze/hybrid` |
| Producción: `npm run build` | Hybrid, salvo variable explícita | Según motor |
| Producción: `npm run build:xgboost` | XGBoost, salida `dist-xgboost/` | `/api/v1/analyze` |

La variable de compilación `PHISHARG_ANALYZER_ENGINE=xgboost` permite usar
`npm run build` con salida normal `dist/` para publicar XGBoost en Vercel.
No es una variable de seguridad y no cambia durante una petición. Si falta la ruta
seleccionada se muestra un error, sin cambiar de clasificador silenciosamente.
Hybrid mantiene obligatorio su contrato XAI; XGBoost no fabrica atribuciones Hybrid.

## Correo y respuesta

Se envían asunto, dirección real del remitente, nombre visible, HTML con sus
destinos `href` y las señales disponibles de cabeceras. El servidor decide el
veredicto; el cliente no vuelve a compararlo con un umbral local de 50%.
`bank_context` se valida y conserva para mostrar dominio remitente, banco asociado
o mencionado y observaciones de autenticación. Una mención bancaria no se presenta
como identidad autenticada.

Ambos motores admiten fase rápida (`?quick=true`) y fase ampliada con idéntico
cuerpo. XGBoost rápido usa fallback y omite SHAP/SLM; la segunda fase puede generar
la explicación. Se solicita un token distinto por fase para respetar el control
de un solo uso. Cancelar una petición cancela también su autorización.

## Autorización y despliegue

El emisor de Vercel recibe solo `{nonce, digest}` y devuelve el permiso HMAC.
El cuerpo del correo va directamente al backend HTTPS. La clave de firma y la
API key no entran en el bundle. El protocolo conserva la audiencia histórica
`phisharg-hybrid`, también al autorizar la ruta XGBoost.

Para el despliegue XGBoost en Vercel:

- Rama de este trabajo: `hybrid-aws-pilot`.
- `PHISHARG_ANALYZER_ENGINE=xgboost` en el entorno de build.
- `API_BASE_URL`: origen HTTPS del servicio audit actualizado en AWS.
- `PHISHARG_TOKEN_KEY`: misma clave secreta que recibe ECS desde Secrets Manager.
- `PHISHARG_RATE_LIMIT_ID`: regla de Vercel requerida por el emisor publicado.
- En ECS, `PHISHARG_CORS_ORIGINS` debe incluir el origen real del add-in y
  `PHISHARG_REPLAY_TABLE` debe identificar el almacén compartido de nonces usados.

En desarrollo, Webpack agrega la API key en su proxy del lado servidor hacia
`http://127.0.0.1:8001`. Se corrigió la opción HTTPS para el esquema de Webpack
Dev Server 5. El manifiesto local se llama PhishARG Local para admitir ambos motores.

## Evidencia

19 pruebas Node y el tipado TypeScript comprueban transporte, tokens, motor
seleccionado, nombre del remitente, preservación de HTML, contexto bancario y
ausencia de un segundo umbral. El probe `scripts/probe-audit-backend.cjs` ejecuta
el cliente TypeScript real y el emisor real contra una API Python temporal.
Prueba cuatro casos sintéticos en dos fases y el rechazo de un token repetido.

Se verificó el artefacto `audit-candidate-v2`. El transporte del probe usa loopback;
no valida una sesión real de Outlook, TLS/ALB en AWS ni una publicación de Vercel.
Los detalles se guardan en `flujo_v2/reports/addin_contract_20261126.json`.

## Cambios existentes en entrega

La comparación de los HEAD c38cdcf y 092c990 confirmó que el cliente de análisis
y el emisor de tokens ya coincidían. Entrega agrega documentación, metadatos
del paquete y un título diferente; esos commits se conservaron en su rama.
