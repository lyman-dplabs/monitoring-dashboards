FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client libpq5 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home monitor
WORKDIR /app
RUN pip install --no-cache-dir psycopg2-binary==2.9.10
COPY backend.py relay.py schema.sql ./
COPY web ./web
USER monitor
ENV BIND=0.0.0.0
EXPOSE 14516
CMD ["python", "backend.py", "serve"]
