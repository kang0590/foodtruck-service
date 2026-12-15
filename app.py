from flask import (
    Flask, render_template, request,
    jsonify, g, Response
)
import sqlite3
import os
import hmac
from datetime import datetime
from zoneinfo import ZoneInfo

app = Flask(__name__)

# ==============================
# 기본 설정
# ==============================

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

DATABASE_DIR = os.path.join(BASE_DIR, "database")
DATABASE = os.path.join(DATABASE_DIR, "foodtruck.db")

os.makedirs(DATABASE_DIR, exist_ok=True)

KST = ZoneInfo("Asia/Seoul")

ADMIN_ID = "admin"
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")


# ==============================
# 한국 시간
# ==============================

def now_kst():
    return datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S")


def today_kst():
    return datetime.now(KST).strftime("%Y-%m-%d")


# ==============================
# 데이터베이스 연결
# ==============================

def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DATABASE, timeout=10)
        g.db.row_factory = sqlite3.Row

        g.db.execute("PRAGMA foreign_keys = ON")
        g.db.execute("PRAGMA busy_timeout = 10000")

    return g.db


@app.teardown_appcontext
def close_db(error=None):
    db = g.pop("db", None)

    if db is not None:
        db.close()


# ==============================
# 데이터베이스 자동 생성
# ==============================

def init_db():
    db = get_db()

    db.executescript("""
        CREATE TABLE IF NOT EXISTS menus (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            price INTEGER NOT NULL CHECK(price >= 0),
            description TEXT NOT NULL,
            emoji TEXT NOT NULL,
            sold_out INTEGER NOT NULL DEFAULT 0
                CHECK(sold_out IN (0, 1))
        );

        CREATE TABLE IF NOT EXISTS orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_type TEXT NOT NULL
                CHECK(order_type IN ('모바일', '현장')),
            status TEXT NOT NULL DEFAULT '접수'
                CHECK(status IN ('접수', '조리 중', '완료')),
            total_price INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS order_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL,
            menu_id INTEGER NOT NULL,
            quantity INTEGER NOT NULL CHECK(quantity > 0),
            unit_price INTEGER NOT NULL,
            FOREIGN KEY(order_id) REFERENCES orders(id),
            FOREIGN KEY(menu_id) REFERENCES menus(id)
        );

        CREATE INDEX IF NOT EXISTS idx_orders_created_at
        ON orders(created_at);

        CREATE INDEX IF NOT EXISTS idx_order_items_order_id
        ON order_items(order_id);
    """)

    # 최초 실행 시 기본 메뉴 등록
    default_menus = [
        (
            1,
            "불고기버거",
            6000,
            "달콤한 불고기 소스와 두툼한 패티",
            "🍔"
        ),
        (
            2,
            "치즈버거",
            5500,
            "고소한 치즈와 육즙 가득한 패티",
            "🧀"
        ),
        (
            3,
            "감자튀김",
            3000,
            "바삭하고 고소한 감자튀김",
            "🍟"
        ),
        (
            4,
            "콜라",
            2000,
            "시원하고 청량한 탄산음료",
            "🥤"
        )
    ]

    db.executemany("""
        INSERT OR IGNORE INTO menus
        (id, name, price, description, emoji)
        VALUES (?, ?, ?, ?, ?)
    """, default_menus)

    db.commit()


# ==============================
# 운영자 인증
# ==============================

@app.before_request
def check_admin():
    if (
        request.path == "/admin"
        or request.path.startswith("/api/admin/")
    ):
        if not ADMIN_PASSWORD:
            return Response(
                "운영자 비밀번호 설정이 필요합니다.",
                status=503
            )

        auth = request.authorization

        if (
            not auth
            or auth.type != "basic"
            or auth.username != ADMIN_ID
            or not hmac.compare_digest(
                (auth.password or "").encode("utf-8"),
                ADMIN_PASSWORD.encode("utf-8")
            )
        ):
            return Response(
                "운영자 인증이 필요합니다.",
                status=401,
                headers={
                    "WWW-Authenticate": 'Basic realm="FoodTruck Admin"'
                }
            )


# ==============================
# 손님 화면
# ==============================

@app.route("/")
def index():
    return render_template("index.html")


# ==============================
# 운영자 화면
# ==============================

@app.route("/admin")
def admin():
    return render_template("admin.html")


# ==============================
# 메뉴 조회
# ==============================

@app.route("/api/menus", methods=["GET"])
def get_menus():
    db = get_db()

    rows = db.execute("""
        SELECT *
        FROM menus
        ORDER BY id ASC
    """).fetchall()

    menus = []

    for row in rows:
        menu = dict(row)
        menu["sold_out"] = bool(menu["sold_out"])

        menus.append(menu)

    return jsonify(menus)


# ==============================
# 품절 설정 및 해제
# ==============================

@app.route(
    "/api/admin/menus/<int:menu_id>/sold-out",
    methods=["PATCH"]
)
def change_sold_out(menu_id):
    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    sold_out = data.get("sold_out")

    if type(sold_out) is not bool:
        return jsonify({
            "error": "품절 상태가 올바르지 않습니다."
        }), 400

    db = get_db()

    cursor = db.execute("""
        UPDATE menus
        SET sold_out = ?
        WHERE id = ?
    """, (int(sold_out), menu_id))

    if cursor.rowcount == 0:
        db.rollback()

        return jsonify({
            "error": "존재하지 않는 메뉴입니다."
        }), 404

    db.commit()

    return jsonify({
        "message": "메뉴 상태가 변경되었습니다.",
        "menu_id": menu_id,
        "sold_out": sold_out
    })


# ==============================
# 주문 생성 공통 함수
# ==============================

def create_order(order_type):
    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 주문 요청입니다."
        }), 400

    items = data.get("items")

    if not isinstance(items, list) or not items:
        return jsonify({
            "error": "주문할 메뉴를 선택해주세요."
        }), 400

    if len(items) > 5:
        return jsonify({
            "error": "주문 가능한 메뉴 종류를 초과했습니다."
        }), 400

    db = get_db()

    try:
        # 동시 주문 및 품절 변경 충돌 방지
        db.execute("BEGIN IMMEDIATE")

        total_price = 0
        order_items = []
        selected_ids = set()

        for item in items:
            if not isinstance(item, dict):
                raise ValueError("잘못된 주문 정보입니다.")

            menu_id = item.get("menu_id")
            quantity = item.get("quantity")

            if (
                type(menu_id) is not int
                or menu_id <= 0
                or menu_id > 2147483647
            ):
                raise ValueError("잘못된 메뉴 번호입니다.")

            if (
                type(quantity) is not int
                or quantity < 1
                or quantity > 99
            ):
                raise ValueError("주문 수량은 1~99개여야 합니다.")

            if menu_id in selected_ids:
                raise ValueError("중복된 메뉴가 있습니다.")

            selected_ids.add(menu_id)

            menu = db.execute("""
                SELECT *
                FROM menus
                WHERE id = ?
            """, (menu_id,)).fetchone()

            if not menu:
                raise ValueError("존재하지 않는 메뉴입니다.")

            # 서버에서도 품절 여부 확인
            if menu["sold_out"]:
                raise ValueError(
                    f'{menu["name"]} 메뉴는 현재 품절입니다.'
                )

            # DB에 저장된 실제 가격으로 계산
            price = menu["price"]

            total_price += price * quantity

            order_items.append((
                menu_id,
                quantity,
                price
            ))

        current_time = now_kst()

        # 주문 등록 및 주문번호 자동 발급
        cursor = db.execute("""
            INSERT INTO orders
            (
                order_type,
                status,
                total_price,
                created_at,
                updated_at
            )
            VALUES (?, ?, ?, ?, ?)
        """, (
            order_type,
            "접수",
            total_price,
            current_time,
            current_time
        ))

        order_id = cursor.lastrowid

        # 주문 상세 내역 저장
        for menu_id, quantity, price in order_items:
            db.execute("""
                INSERT INTO order_items
                (
                    order_id,
                    menu_id,
                    quantity,
                    unit_price
                )
                VALUES (?, ?, ?, ?)
            """, (
                order_id,
                menu_id,
                quantity,
                price
            ))

        db.commit()

        return jsonify({
            "message": "주문이 접수되었습니다.",
            "order_id": order_id,
            "status": "접수",
            "total_price": total_price
        }), 201

    except ValueError as error:
        db.rollback()

        return jsonify({
            "error": str(error)
        }), 400

    except sqlite3.Error:
        db.rollback()
        app.logger.exception("주문 저장 실패")

        return jsonify({
            "error": "주문을 저장하지 못했습니다."
        }), 500


# ==============================
# 모바일 주문 접수
# ==============================

@app.route("/api/orders", methods=["POST"])
def mobile_order():
    return create_order("모바일")


# ==============================
# 현장 주문 접수
# ==============================

@app.route("/api/admin/orders", methods=["POST"])
def offline_order():
    return create_order("현장")


# ==============================
# 주문 상세 불러오기
# ==============================

def get_order_detail(order):
    db = get_db()

    result = dict(order)

    items = db.execute("""
        SELECT
            menus.name,
            menus.emoji,
            order_items.quantity,
            order_items.unit_price
        FROM order_items
        JOIN menus
            ON order_items.menu_id = menus.id
        WHERE order_items.order_id = ?
        ORDER BY order_items.id ASC
    """, (order["id"],)).fetchall()

    result["items"] = [
        dict(item) for item in items
    ]

    return result


# ==============================
# 손님 주문번호 조회
# ==============================

@app.route("/api/orders/<int:order_id>", methods=["GET"])
def get_order(order_id):
    db = get_db()

    if order_id > 9223372036854775807:
        return jsonify({
            "error": "잘못된 주문번호입니다."
        }), 400

    order = db.execute("""
        SELECT *
        FROM orders
        WHERE id = ?
    """, (order_id,)).fetchone()

    if not order:
        return jsonify({
            "error": "해당 주문번호를 찾을 수 없습니다."
        }), 404

    return jsonify(get_order_detail(order))


# ==============================
# 운영자 전체 주문 조회
# 날짜별 주문 내역 조회
# ==============================

@app.route("/api/admin/orders", methods=["GET"])
def get_admin_orders():
    db = get_db()

    date = request.args.get("date", today_kst())

    try:
        parsed_date = datetime.strptime(
            date,
            "%Y-%m-%d"
        )

        date = parsed_date.strftime("%Y-%m-%d")

    except ValueError:
        return jsonify({
            "error": "날짜 형식이 올바르지 않습니다."
        }), 400

    orders = db.execute("""
        SELECT *
        FROM orders
        WHERE created_at BETWEEN ? AND ?
        ORDER BY id ASC
    """, (
        date + " 00:00:00",
        date + " 23:59:59"
    )).fetchall()

    result = [
        get_order_detail(order)
        for order in orders
    ]

    return jsonify(result)


# ==============================
# 주문 상태 변경
# ==============================

@app.route(
    "/api/admin/orders/<int:order_id>/status",
    methods=["PATCH"]
)
def change_order_status(order_id):
    db = get_db()

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    new_status = data.get("status")

    if new_status not in ["조리 중", "완료"]:
        return jsonify({
            "error": "올바르지 않은 주문 상태입니다."
        }), 400

    if order_id > 9223372036854775807:
        return jsonify({
            "error": "잘못된 주문번호입니다."
        }), 400

    # 정상적인 상태 변경 순서만 허용
    previous_status = {
        "조리 중": "접수",
        "완료": "조리 중"
    }

    cursor = db.execute("""
        UPDATE orders
        SET status = ?,
            updated_at = ?
        WHERE id = ?
        AND status = ?
    """, (
        new_status,
        now_kst(),
        order_id,
        previous_status[new_status]
    ))

    if cursor.rowcount == 0:
        db.rollback()

        return jsonify({
            "error": "주문이 없거나 이미 상태가 변경되었습니다."
        }), 409

    db.commit()

    return jsonify({
        "message": "주문 상태가 변경되었습니다.",
        "order_id": order_id,
        "status": new_status
    })


# ==============================
# 서버 상태 확인
# ==============================

@app.route("/health")
@app.route("/api/health")
def health():
    db = get_db()

    db.execute("SELECT 1").fetchone()

    return jsonify({
        "status": "OK",
        "database": "connected",
        "time": now_kst()
    })


# ==============================
# 서버 시작 시 DB 초기화
# ==============================

with app.app_context():
    init_db()


# ==============================
# 개발용 서버 실행
# ==============================

if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False
    )