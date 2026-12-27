{{- define "tollgate.labels" -}}
{{- /* Checked here, because Kubernetes would only refuse the Service, after the migration has changed the database */ -}}
{{- if not (regexMatch "^[a-z]([-a-z0-9]{0,43}[a-z0-9])?$" .Release.Name) }}
{{- fail "the release name must start with a letter, have at most 45 characters, and no dot" }}
{{- end -}}
app.kubernetes.io/part-of: tollgate
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}

{{/* Labels that find the pods. They must never change. Call with (list . "gateway") */}}
{{- define "tollgate.selector" -}}
app.kubernetes.io/name: {{ index . 1 }}
app.kubernetes.io/instance: {{ (index . 0).Release.Name }}
{{- end }}

{{/* Call with (list . .Values.gateway.image) */}}
{{- define "tollgate.image" -}}
{{- $image := index . 1 -}}
{{ $image.repository }}{{ if $image.digest }}@{{ $image.digest }}{{ else }}:{{ $image.tag | default (index . 0).Chart.AppVersion }}{{ end }}
{{- end }}

{{/* Call with the user ID of the image */}}
{{- define "tollgate.podSecurity" -}}
automountServiceAccountToken: false
securityContext:
  runAsNonRoot: true
  runAsUser: {{ . }}
  runAsGroup: {{ . }}
  fsGroup: {{ . }}
  seccompProfile: { type: RuntimeDefault }
{{- end }}

{{- define "tollgate.containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: { drop: [ALL] }
{{- end }}

{{- define "tollgate.telemetry" -}}
{{- with .Values.telemetry.metricsEndpoint }}
- { name: OTEL_EXPORTER_OTLP_METRICS_ENDPOINT, value: {{ . | quote }} }
{{- end }}
{{- with .Values.telemetry.tracesEndpoint }}
- { name: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, value: {{ . | quote }} }
{{- end }}
{{- end }}
