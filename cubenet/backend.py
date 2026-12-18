"""Private CubeNet topology API and atomic snapshot ingestion."""
import os
from contextlib import closing
import gzip
import json
import math
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent
LABELS = os.getenv('OBSERVERS','R1').split(',')
ID = re.compile(r'[0-9a-f]{16}')
ASSETS = {'/':'index.html','/index.html':'index.html','/embed':'index.html','/style.css':'style.css','/app.js':'app.js'}
TYPES = {'html':'text/html','css':'text/css','js':'application/javascript'}


def database():
    import psycopg2
    return psycopg2.connect('',connect_timeout=4)


def encode(value):
    return json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()


def prepare(graph):
    ids = {n['id'] for n in graph['nodes']}
    if not ids or len(ids)!=len(graph['nodes']) or not all(ID.fullmatch(n) for n in ids):
        raise ValueError('unknown or repeated ID')
    seen = set()
    if not graph['edges'] or not set(graph['observers']).issubset(LABELS):
        raise ValueError('missing topology or unknown observer')
    for e in graph['edges']:
        key = tuple(sorted((e['a'],e['b'])))
        if key in seen or key[0]==key[1] or not ids.issuperset(key):
            raise ValueError('inconsistent endpoints')
        seen.add(key)
        e['a'],e['b'] = key
        if e['ms'] is not None and (e['ms']<0 or not math.isfinite(e['ms']) or not e['session']):
            raise ValueError('invalid measurement')
    return graph


def summarize(g):
    values=sorted(e['ms'] for e in g['edges'] if e['ms'] is not None)
    return dict(ts=g['ts'],observers=g['observers'],source=g['source'],nodes=len(g['nodes']),
                edges=len(g['edges']),measured=len(values),sessions=sum(bool(e['session']) for e in g['edges']),
                observer_edges={obs:sum(obs in e['session'] for e in g['edges']) for obs in g['observers']},
                quantiles={str(q):values[math.ceil(q*len(values))-1] for q in (.5,.95,.99) if values})


def insert(cur,g):
    from psycopg2.extras import execute_values
    info=summarize(prepare(g))
    body=gzip.compress(encode(g),compresslevel=4)
    cur.execute('INSERT INTO snapshots VALUES (%s,%s,%s) ON CONFLICT DO NOTHING RETURNING ts',
                (g['ts'],json.dumps(info),body))
    if cur.fetchone():
        measured=[(g['ts'],e['a'],e['b'],e['ms']) for e in g['edges'] if e['ms'] is not None]
        execute_values(cur,'INSERT INTO latency VALUES %s',measured,page_size=1000)
    return info


def ingest(packet):
    with closing(database()) as conn, conn, conn.cursor() as cur:
        status=packet['status']
        cur.execute('INSERT INTO attempts VALUES (%s,%s) ON CONFLICT DO NOTHING',
                    (status['last_attempt'],json.dumps(status)))
        if packet.get('graph'):
            print(json.dumps(insert(cur,packet['graph']),ensure_ascii=False))
        if status['last_attempt'] % 3600 < 90:
            cur.execute("DELETE FROM snapshots WHERE ts < extract(epoch from now())-30*86400")
            cur.execute('DELETE FROM attempts WHERE ts < extract(epoch from now())-30*86400')


def recent(cur,limit):
    cur.execute('SELECT details FROM attempts ORDER BY ts DESC LIMIT 1')
    status=(cur.fetchone() or [{}])[0]
    cur.execute('SELECT info FROM snapshots ORDER BY ts DESC LIMIT %s',(limit,))
    return [r[0] for r in cur],status


def metrics(cur):
    snapshots,status=recent(cur,1)
    lines=['cubenet_last_attempt_timestamp_seconds '+str(status.get('last_attempt',0))]
    fresh=0 <= time.time()-status.get('last_attempt',0) < 180
    for obs in LABELS:
        lines.append('cubenet_observer_up{observer="%s"} %d'%(obs,fresh and obs in status.get('ok',[])))
    if snapshots:
        s=snapshots[0]
        for metric,field in [('snapshot_timestamp_seconds','ts'),('nodes','nodes'),('edges','edges'),
                             ('session_edges','sessions'),('measured_edges','measured')]:
            lines.append('cubenet_'+metric+' '+str(s[field]))
        for obs,count in s['observer_edges'].items():
            lines.append('cubenet_observer_edges{observer="%s"} %d'%(obs,count))
        for q,value in s['quantiles'].items():
            lines.append('cubenet_srtt_seconds{percentile="%s"} %s'%(q,value/1000))
    descriptions = {
        'last_attempt_timestamp_seconds':'Timestamp of the latest reported collection attempt.',
        'observer_up':'One for a reporter present on the last fresh batch, otherwise zero.',
        'snapshot_timestamp_seconds':'Timestamp of the last accepted topology snapshot.',
        'nodes':'Distinct identities in the latest snapshot.',
        'edges':'Unique undirected edges in the latest snapshot.',
        'session_edges':'Edges with session evidence.',
        'measured_edges':'Edges with measured TCP SRTT.',
        'observer_edges':'Session edges per reporting observer.',
        'srtt_seconds':'Quantiles across measured edge SRTT medians in seconds.',
    }
    output=[]
    emitted=set()
    for line in lines:
        name=line.split()[0].split('{')[0]
        if name not in emitted:
            output.extend([f'# HELP {name} '+descriptions[name.removeprefix('cubenet_')],f'# TYPE {name} gauge'])
            emitted.add(name)
        output.append(line)
    return ('\n'.join(output)+'\n').encode()


class Handler(BaseHTTPRequestHandler):
    def respond(self,body,kind='application/json',compressed=False):
        self.send_response(200)
        self.send_header('Content-Type',kind+'; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        ancestor = "'none'"
        self.send_header('Content-Security-Policy',f"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors {ancestor}")
        if compressed:
            self.send_header('Content-Encoding','gzip')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        try:
            self.handle_get()
        except (KeyError,ValueError,IndexError):
            self.send_error(400)
        except (BrokenPipeError,ConnectionResetError):
            pass
        except Exception as exc:
            self.log_error('request failed: %s',type(exc).__name__)
            self.send_error(503)

    def handle_get(self):
        path=urlsplit(self.path)
        if path.path in ASSETS:
            name=ASSETS[path.path]
            return self.respond((ROOT/'web'/name).read_bytes(),TYPES[name.split('.')[-1]])
        params=parse_qs(path.query,max_num_fields=8)
        with closing(database()) as conn, conn, conn.cursor() as cur:
            if path.path=='/metrics':
                return self.respond(metrics(cur),'text/plain; version=0.0.4')
            if path.path=='/api/snapshots':
                snapshots,status=recent(cur,1440)
                if len(snapshots)==1440:
                    cur.execute("""SELECT info FROM snapshots WHERE ts<%s AND
                        ts IN (SELECT max(ts) FROM snapshots GROUP BY ts/3600)
                        ORDER BY ts DESC""",(snapshots[-1]['ts'],))
                    snapshots.extend(r[0] for r in cur)
                for s in snapshots:
                    s.pop('quantiles',None)
                    s.pop('observer_edges',None)
                return self.respond(encode(dict(snapshots=snapshots,status=status)))
            if path.path=='/api/graph':
                cur.execute('SELECT body FROM snapshots WHERE ts=%s',(int(params['ts'][0]),))
                row=cur.fetchone()
                if row:
                    raw=bytes(row[0])
                    if 'gzip' in self.headers.get('Accept-Encoding',''):
                        return self.respond(raw,compressed=True)
                    return self.respond(gzip.decompress(raw))
            if path.path=='/api/history':
                a,b=sorted([params['a'][0],params['b'][0]])
                if not ID.fullmatch(a) or not ID.fullmatch(b) or a==b:
                    raise ValueError
                end=int(params['end'][0])
                hours=max(1,min(720,int(params['hours'][0])))
                cur.execute('''SELECT s.ts,l.ms FROM snapshots s LEFT JOIN latency l
                             ON l.ts=s.ts AND l.a=%s AND l.b=%s WHERE s.ts BETWEEN %s AND %s
                             ORDER BY s.ts''',(a,b,end-hours*3600,end))
                return self.respond(encode(dict(points=cur.fetchall())))
        self.send_error(404)


if __name__=='__main__':
    action=sys.argv[1]
    if action=='serve':
        ThreadingHTTPServer((os.getenv('BIND','127.0.0.1'),14516),Handler).serve_forever()
    else:
        raise SystemExit('Usage: python backend.py serve')
