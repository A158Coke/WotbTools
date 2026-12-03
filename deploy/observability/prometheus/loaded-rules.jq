.status == "success" and
([.data.groups[] | select(.name == "wotb-production-anomalies")] |
 length == 1 and (.[0] |
   .interval == 15 and
   ([.rules[].name] | sort) == ([
     "WotbTargetDown", "WotbTargetMissing", "WotbBackendHighErrorRate",
     "WotbBackendHighLatency", "WotbAiQueuePressure", "wotb:backend_http_requests:increase5m",
     "wotb:backend_http_5xx_requests:increase5m", "wotb:backend_http_p95_seconds:5m"
   ] | sort) and
   all(.rules[]; .health == "ok" and (.lastError // "") == "")))
