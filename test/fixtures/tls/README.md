# Test TLS certificate

Self-signed certificate and key for `localhost` and `127.0.0.1`, used only by
the transport unit tests to run a local TLS server. Not a secret: never use it
for anything else. Regenerate with:

```sh
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout localhost.key -out localhost.crt -days 36500 -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```
