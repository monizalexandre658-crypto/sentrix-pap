#!/usr/bin/env bash
# SentriX — cópia de segurança diária da base de dados e dos ficheiros enviados (no servidor).
#
# Uso:   ./backup.sh                 (na pasta deploy)
# Cron:  15 3 * * * cd /opt/sentrix/deploy && ./backup.sh >> /var/log/sentrix-backup.log 2>&1
#
# Guarda em /opt/sentrix-backups (fora do repositório) e apaga as cópias com mais de 14 dias.
# Uma cópia só no mesmo servidor não protege contra perder o servidor: copiar também para fora
# (ex.: rclone para um armazenamento externo, ou scp para o PC).
set -euo pipefail

DEST="${SENTRIX_BACKUP_DIR:-/opt/sentrix-backups}"
KEEP_DAYS="${SENTRIX_BACKUP_DAYS:-14}"
STAMP="$(date +%F_%H%M)"
mkdir -p "$DEST"
chmod 700 "$DEST"

DB_FILE="$DEST/sentrix-$STAMP.dump"
docker compose exec -T postgres pg_dump -U sentrix -Fc sentrix > "$DB_FILE.tmp"
# Confirma que a cópia é legível (lista o conteúdo) antes de a dar como boa.
docker compose exec -T postgres pg_restore --list < "$DB_FILE.tmp" > /dev/null
mv "$DB_FILE.tmp" "$DB_FILE"

UP_FILE="$DEST/uploads-$STAMP.tar.gz"
# root só neste contentor temporário: a pasta de destino é do root (chmod 700).
docker compose run --rm --no-deps -T --user 0 -v "$DEST":/out --entrypoint sh backend \
  -c "tar -czf /out/uploads-$STAMP.tar.gz -C /app uploads"

chmod 600 "$DB_FILE" "$UP_FILE"
find "$DEST" -maxdepth 1 -type f \( -name 'sentrix-*.dump' -o -name 'uploads-*.tar.gz' \) -mtime +"$KEEP_DAYS" -delete

echo "$(date -Is) backup ok: $(basename "$DB_FILE") ($(du -h "$DB_FILE" | cut -f1)), $(basename "$UP_FILE")"
