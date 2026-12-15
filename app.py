from flask import (
    Flask, render_template, request,
    jsonify, g, Response
)

import pymysql
import os
import hmac
import hashlib
import secrets
import re

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo


app = Flask(__name__)

app.config["MAX_CONTENT_LENGTH"] = 32768

DB_HOST = os.environ["DB_HOST"]
DB_USER = os.environ["DB_USER"]
DB_PASSWORD = os.environ["DB_PASSWORD"]
DB_NAME = os.environ.get("DB_NAME", "foodtruck")
DB_PORT = int(os.environ.get("DB_PORT", "3306"))

ADMIN_ID = "admin"
ADMIN_PASSWORD = os.environ["ADMIN_PASSWORD"]

KST = ZoneInfo("Asia/Seoul")


# =====================================
# 시간 설정
# =====================================

def now_kst():
    return datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S")


def today_kst():
    return datetime.now(KST).strftime("%Y-%m-%d")


def get_date_range():

    date = request.args.get("date", today_kst())

    try:
        start = datetime.strptime(date, "%Y-%m-%d")
        return start, start + timedelta(days=1)

    except (ValueError, OverflowError):
        raise ApiError("날짜를 확인해주세요.")


# =====================================
# 예외 처리
# =====================================

class ApiError(Exception):

    def __init__(self, message, status=400):
        self.message = message
        self.status = status


@app.errorhandler(ApiError)
def api_error(error):

    if "db" in g:
        g.db.rollback()

    return jsonify({
        "error": error.message
    }), error.status


@app.errorhandler(pymysql.MySQLError)
def database_error(error):

    if "db" in g:
        try:
            g.db.rollback()
        except pymysql.MySQLError:
            pass

    app.logger.exception("RDS 처리 오류")

    return jsonify({
        "error": "데이터베이스 처리에 실패했습니다."
    }), 503


# =====================================
# RDS MySQL 연결
# =====================================

def get_db():

    if "db" not in g:

        g.db = pymysql.connect(
            host=DB_HOST,
            user=DB_USER,
            password=DB_PASSWORD,
            database=DB_NAME,
            port=DB_PORT,
            charset="utf8mb4",
            cursorclass=pymysql.cursors.DictCursor,
            connect_timeout=10,
            read_timeout=15,
            write_timeout=15,
            autocommit=False
        )

    return g.db


@app.teardown_appcontext
def close_db(error=None):

    db = g.pop("db", None)

    if db is not None:
        db.close()


def fetch_one(sql, params=()):

    with get_db().cursor() as cursor:
        cursor.execute(sql, params)
        return cursor.fetchone()


def fetch_all(sql, params=()):

    with get_db().cursor() as cursor:
        cursor.execute(sql, params)
        return cursor.fetchall()


def execute(sql, params=()):

    with get_db().cursor() as cursor:
        cursor.execute(sql, params)
        return cursor.rowcount, cursor.lastrowid


def get_json_data():

    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        raise ApiError("잘못된 요청입니다.")

    return data


# =====================================
# RDS 초기화
# =====================================

def init_db():

    db = get_db()

    with db.cursor() as cursor:

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS menus (
                id INT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(100) NOT NULL,
                price INT NOT NULL,
                description VARCHAR(255) NOT NULL,
                emoji VARCHAR(20) NOT NULL,
                sold_out BOOLEAN NOT NULL DEFAULT FALSE,
                is_active BOOLEAN NOT NULL DEFAULT TRUE
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS orders (
                id INT AUTO_INCREMENT PRIMARY KEY,
                order_type ENUM('모바일','현장') NOT NULL,
                status ENUM('접수','조리 중','완료')
                    NOT NULL DEFAULT '접수',
                total_price INT NOT NULL,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
                cancelled_at DATETIME NULL,
                cancelled_by VARCHAR(20) NULL,
                INDEX idx_created_at (created_at)
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS order_items (
                id INT AUTO_INCREMENT PRIMARY KEY,
                order_id INT NOT NULL,
                menu_id INT NOT NULL,
                quantity INT NOT NULL,
                unit_price INT NOT NULL,
                FOREIGN KEY (order_id)
                    REFERENCES orders(id),
                FOREIGN KEY (menu_id)
                    REFERENCES menus(id)
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS store_settings (
                id INT PRIMARY KEY,
                is_open BOOLEAN NOT NULL DEFAULT TRUE
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS order_pickups (
                order_id INT PRIMARY KEY,
                token_hash CHAR(64) NOT NULL,
                pickup_code CHAR(6) NOT NULL,
                picked_up_at DATETIME NULL,
                FOREIGN KEY (order_id)
                    REFERENCES orders(id)
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        # 기존 데이터베이스에 필요한 컬럼 추가
        migrations = [
            (
                "menus",
                "is_active",
                """ALTER TABLE menus
                   ADD COLUMN is_active BOOLEAN
                   NOT NULL DEFAULT TRUE"""
            ),
            (
                "orders",
                "cancelled_at",
                """ALTER TABLE orders
                   ADD COLUMN cancelled_at DATETIME NULL"""
            ),
            (
                "orders",
                "cancelled_by",
                """ALTER TABLE orders
                   ADD COLUMN cancelled_by VARCHAR(20) NULL"""
            )
        ]

        for table, column, sql in migrations:

            cursor.execute("""
                SELECT COUNT(*) AS cnt
                FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = %s
                  AND COLUMN_NAME = %s
            """, (table, column))

            if cursor.fetchone()["cnt"] == 0:
                cursor.execute(sql)

        cursor.execute("""
            INSERT IGNORE INTO store_settings
                (id, is_open)
            VALUES (1, TRUE)
        """)

        cursor.execute("""
            SELECT COUNT(*) AS cnt FROM menus
        """)

        if cursor.fetchone()["cnt"] == 0:

            default_menus = [
                (
                    "불고기버거", 6000,
                    "달콤한 불고기 소스와 두툼한 패티", "🍔"
                ),
                (
                    "치즈버거", 5500,
                    "고소한 치즈와 육즙 가득한 패티", "🧀"
                ),
                (
                    "감자튀김", 3000,
                    "바삭하고 고소한 감자튀김", "🍟"
                ),
                (
                    "콜라", 2000,
                    "시원하고 청량한 탄산음료", "🥤"
                )
            ]

            cursor.executemany("""
                INSERT INTO menus
                (name, price, description, emoji)
                VALUES (%s, %s, %s, %s)
            """, default_menus)

    db.commit()


# =====================================
# 운영자 인증
# =====================================

@app.before_request
def check_admin():

    if (
        request.path == "/admin"
        or request.path.startswith("/api/admin/")
    ):

        auth = request.authorization

        if (
            not ADMIN_PASSWORD
            or not auth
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
                    "WWW-Authenticate":
                        'Basic realm="FoodTruck Admin"'
                }
            )


@app.after_request
def prevent_cache(response):

    if (
        request.path.startswith("/api/")
        or request.path == "/admin"
    ):
        response.headers["Cache-Control"] = "no-store"

    return response


# =====================================
# 화면 연결
# =====================================

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/admin")
def admin():
    return render_template("admin.html")


# =====================================
# 영업 관리
# =====================================

@app.route("/api/store")
def get_store_status():

    store = fetch_one("""
        SELECT is_open
        FROM store_settings
        WHERE id = 1
    """)

    return jsonify({
        "is_open": bool(store and store["is_open"]),
        **mobile_capacity()
    })


@app.route("/api/admin/store", methods=["PATCH"])
def change_store_status():

    data = get_json_data()

    is_open = data.get("is_open")

    if type(is_open) is not bool:
        raise ApiError("영업 상태를 확인해주세요.")

    execute("""
        UPDATE store_settings
        SET is_open = %s
        WHERE id = 1
    """, (int(is_open),))

    get_db().commit()

    return jsonify({
        "is_open": is_open,
        "message": (
            "영업을 시작했습니다."
            if is_open
            else "영업을 종료했습니다."
        )
    })


# =====================================
# 메뉴 조회
# =====================================

@app.route("/api/menus")
def get_menus():

    menus = fetch_all("""
        SELECT id, name, price, description,
               emoji, sold_out
        FROM menus
        WHERE is_active = 1
        ORDER BY id
    """)

    for menu in menus:
        menu["sold_out"] = bool(menu["sold_out"])

    return jsonify(menus)


# =====================================
# 메뉴 추가
# =====================================

@app.route("/api/admin/menus", methods=["POST"])
def add_menu():

    data = get_json_data()

    name = data.get("name", "")
    price = data.get("price")
    description = data.get("description", "")
    emoji = data.get("emoji", "🍽️")

    if not all(
        isinstance(v, str)
        for v in [name, description, emoji]
    ):
        raise ApiError("메뉴 정보를 확인해주세요.")

    name = name.strip()
    description = description.strip()
    emoji = emoji.strip() or "🍽️"

    if not name or len(name) > 30:
        raise ApiError("메뉴명은 1~30자로 입력해주세요.")

    if type(price) is not int or not 1 <= price <= 1000000:
        raise ApiError("가격을 확인해주세요.")

    if len(description) > 100 or len(emoji) > 20:
        raise ApiError("메뉴 설명 또는 아이콘이 너무 깁니다.")

    fetch_one("""
        SELECT id FROM store_settings
        WHERE id = 1 FOR UPDATE
    """)

    menus = fetch_all("""
        SELECT id, name
        FROM menus
        WHERE is_active = 1
        FOR UPDATE
    """)

    if len(menus) >= 5:
        raise ApiError("메뉴는 최대 5개까지 등록 가능합니다.")

    if any(m["name"] == name for m in menus):
        raise ApiError("이미 등록된 메뉴입니다.")

    _, menu_id = execute("""
        INSERT INTO menus
        (name, price, description, emoji)
        VALUES (%s, %s, %s, %s)
    """, (name, price, description, emoji))

    get_db().commit()

    return jsonify({
        "message": "메뉴가 등록되었습니다.",
        "menu_id": menu_id
    }), 201


# =====================================
# 메뉴 삭제
# =====================================

@app.route(
    "/api/admin/menus/<int:menu_id>",
    methods=["DELETE"]
)
def delete_menu(menu_id):

    fetch_one("""
        SELECT id FROM store_settings
        WHERE id = 1 FOR UPDATE
    """)

    menus = fetch_all("""
        SELECT id FROM menus
        WHERE is_active = 1
        FOR UPDATE
    """)

    if not any(m["id"] == menu_id for m in menus):
        raise ApiError("존재하지 않는 메뉴입니다.", 404)

    if len(menus) <= 3:
        raise ApiError("최소 3개의 메뉴를 유지해야 합니다.")

    execute("""
        UPDATE menus
        SET is_active = 0,
            sold_out = 1
        WHERE id = %s
    """, (menu_id,))

    get_db().commit()

    return jsonify({
        "message": "메뉴가 삭제되었습니다."
    })


# =====================================
# 품절 설정
# =====================================

@app.route(
    "/api/admin/menus/<int:menu_id>/sold-out",
    methods=["PATCH"]
)
def change_sold_out(menu_id):

    data = get_json_data()

    sold_out = data.get("sold_out")

    if type(sold_out) is not bool:
        raise ApiError("품절 상태를 확인해주세요.")

    menu = fetch_one("""
        SELECT id FROM menus
        WHERE id = %s AND is_active = 1
        FOR UPDATE
    """, (menu_id,))

    if not menu:
        raise ApiError("존재하지 않는 메뉴입니다.", 404)

    execute("""
        UPDATE menus
        SET sold_out = %s
        WHERE id = %s
    """, (int(sold_out), menu_id))

    get_db().commit()

    return jsonify({
        "message": "메뉴 상태가 변경되었습니다."
    })


# =====================================
# 주문 생성
# =====================================


MOBILE_ORDER_LIMIT = 10


def mobile_capacity():

    result = fetch_one("""
        SELECT COUNT(*) AS cnt
        FROM orders
        WHERE order_type = '모바일'
          AND status IN ('접수', '조리 중')
          AND cancelled_at IS NULL
    """)

    count = int(result["cnt"])

    return {
        "mobile_count": count,
        "mobile_limit": MOBILE_ORDER_LIMIT,
        "mobile_remaining": max(0, MOBILE_ORDER_LIMIT - count),
        "mobile_full": count >= MOBILE_ORDER_LIMIT
    }


def create_order(order_type):

    data = get_json_data()

    items = data.get("items")

    if not isinstance(items, list) or not items:
        raise ApiError("메뉴를 선택해주세요.")

    if len(items) > 5:
        raise ApiError("주문 메뉴를 확인해주세요.")

    selected = {}

    for item in items:

        if not isinstance(item, dict):
            raise ApiError("잘못된 주문 정보입니다.")

        menu_id = item.get("menu_id")
        quantity = item.get("quantity")

        if (
            type(menu_id) is not int
            or not 1 <= menu_id <= 2147483647
        ):
            raise ApiError("잘못된 메뉴 번호입니다.")

        if (
            type(quantity) is not int
            or not 1 <= quantity <= 99
        ):
            raise ApiError("수량은 1~99개여야 합니다.")

        if menu_id in selected:
            raise ApiError("중복된 메뉴입니다.")

        selected[menu_id] = quantity

    store = fetch_one("""
        SELECT is_open
        FROM store_settings
        WHERE id = 1
        FOR UPDATE
    """)

    if not store or not store["is_open"]:
        raise ApiError("현재 영업이 종료되었습니다.")

    # 모바일 주문 최대 10건 제한
    if order_type == "모바일":

        capacity = mobile_capacity()

        if capacity["mobile_full"]:

            raise ApiError(
                "현재 모바일 주문이 10건으로 마감되었습니다. 잠시 후 다시 이용해주세요.",
                409
            )


    total_price = 0
    order_items = []

    for menu_id in sorted(selected):

        quantity = selected[menu_id]

        menu = fetch_one("""
            SELECT id, name, price, sold_out
            FROM menus
            WHERE id = %s AND is_active = 1
            FOR UPDATE
        """, (menu_id,))

        if not menu:
            raise ApiError("판매가 종료된 메뉴입니다.")

        if menu["sold_out"]:
            raise ApiError(
                f'{menu["name"]} 메뉴는 품절입니다.'
            )

        price = menu["price"]

        total_price += price * quantity

        order_items.append((
            menu_id,
            quantity,
            price
        ))

    now = now_kst()

    _, order_id = execute("""
        INSERT INTO orders
        (
            order_type,
            status,
            total_price,
            created_at,
            updated_at
        )
        VALUES (%s, '접수', %s, %s, %s)
    """, (
        order_type,
        total_price,
        now,
        now
    ))

    for menu_id, quantity, price in order_items:

        execute("""
            INSERT INTO order_items
            (
                order_id,
                menu_id,
                quantity,
                unit_price
            )
            VALUES (%s, %s, %s, %s)
        """, (
            order_id,
            menu_id,
            quantity,
            price
        ))

    # 수령표 인증 정보
    pickup_token = secrets.token_urlsafe(32)

    token_hash = hashlib.sha256(
        pickup_token.encode("utf-8")
    ).hexdigest()

    pickup_code = f"{secrets.randbelow(1000000):06d}"

    execute("""
        INSERT INTO order_pickups
        (order_id, token_hash, pickup_code)
        VALUES (%s, %s, %s)
    """, (
        order_id,
        token_hash,
        pickup_code
    ))

    get_db().commit()

    result = {
        "order_id": order_id,
        "status": "접수",
        "total_price": total_price,
        "message": "주문이 접수되었습니다."
    }

    if order_type == "현장":
        result["pickup_code"] = pickup_code

    response = jsonify(result)

    if order_type == "모바일":

        response.set_cookie(
            f"pickup_{order_id}",
            pickup_token,
            max_age=86400,
            httponly=True,
            secure=request.is_secure,
            samesite="Lax",
            path=f"/api/orders/{order_id}"
        )

    return response, 201


@app.route("/api/orders", methods=["POST"])
def mobile_order():
    return create_order("모바일")


@app.route("/api/admin/orders", methods=["POST"])
def offline_order():
    return create_order("현장")


# =====================================
# 본인 주문 인증
# =====================================

def is_order_owner(order_id, pickup):

    if not pickup:
        return False

    token = request.cookies.get(
        f"pickup_{order_id}", ""
    )

    if not token:
        return False

    token_hash = hashlib.sha256(
        token.encode("utf-8")
    ).hexdigest()

    return hmac.compare_digest(
        pickup["token_hash"],
        token_hash
    )


# =====================================
# 주문 상세 조회
# =====================================

def get_order_detail(order):

    order["items"] = fetch_all("""
        SELECT
            m.name,
            m.emoji,
            oi.quantity,
            oi.unit_price
        FROM order_items oi
        JOIN menus m ON m.id = oi.menu_id
        WHERE oi.order_id = %s
        ORDER BY oi.id
    """, (order["id"],))

    order["cancelled"] = (
        order["cancelled_at"] is not None
    )

    if order["cancelled"]:
        order["status"] = "주문 취소"

    for field in [
        "created_at",
        "updated_at",
        "cancelled_at"
    ]:

        if order.get(field):
            order[field] = order[field].strftime(
                "%Y-%m-%d %H:%M:%S"
            )

    return order


# =====================================
# 손님 주문 상태 조회
# =====================================

@app.route("/api/orders/<int:order_id>")
def get_order(order_id):

    if not 1 <= order_id <= 2147483647:
        raise ApiError("잘못된 주문번호입니다.")

    order = fetch_one("""
        SELECT *
        FROM orders
        WHERE id = %s
    """, (order_id,))

    if not order:
        raise ApiError("주문번호를 찾을 수 없습니다.", 404)

    pickup = fetch_one("""
        SELECT token_hash, pickup_code, picked_up_at
        FROM order_pickups
        WHERE order_id = %s
    """, (order_id,))

    cancelled = order["cancelled_at"] is not None

    if not is_order_owner(order_id, pickup):

        return jsonify({
            "id": order_id,
            "status": (
                "주문 취소" if cancelled
                else order["status"]
            ),
            "cancelled": cancelled,
            "is_owner": False
        })

    result = get_order_detail(order)

    result["is_owner"] = True

    result["picked_up"] = (
        pickup["picked_up_at"] is not None
    )

    result["can_cancel"] = (
        not cancelled
        and order["status"] == "접수"
        and not result["picked_up"]
    )

    if (
        not cancelled
        and order["status"] == "완료"
        and not result["picked_up"]
    ):
        result["pickup_code"] = pickup["pickup_code"]

    return jsonify(result)


# =====================================
# 운영자 주문 조회
# =====================================

@app.route("/api/admin/orders", methods=["GET"])
def get_admin_orders():

    start, end = get_date_range()

    orders = fetch_all("""
        SELECT
            o.*,
            p.order_id IS NOT NULL AS has_pickup,
            p.picked_up_at IS NOT NULL AS picked_up
        FROM orders o
        LEFT JOIN order_pickups p
            ON o.id = p.order_id
        WHERE o.created_at >= %s
          AND o.created_at < %s
        ORDER BY o.id ASC
    """, (start, end))

    result = []

    for order in orders:

        order["has_pickup"] = bool(order["has_pickup"])
        order["picked_up"] = bool(order["picked_up"])

        result.append(get_order_detail(order))

    return jsonify(result)


# =====================================
# 주문 취소 공통 처리
# =====================================

def cancel_order(order_id, cancelled_by):

    order = fetch_one("""
        SELECT id, status, order_type, cancelled_at
        FROM orders
        WHERE id = %s
        FOR UPDATE
    """, (order_id,))

    if not order:
        raise ApiError("주문을 찾을 수 없습니다.", 404)

    # 손님은 본인이 주문한 모바일 주문만 취소
    if cancelled_by == "손님":

        pickup = fetch_one("""
            SELECT token_hash
            FROM order_pickups
            WHERE order_id = %s
        """, (order_id,))

        if (
            order["order_type"] != "모바일"
            or not is_order_owner(order_id, pickup)
        ):
            raise ApiError(
                "본인이 주문한 내역만 취소할 수 있습니다.",
                403
            )

    if order["cancelled_at"] is not None:
        raise ApiError("이미 취소된 주문입니다.", 409)

    if order["status"] != "접수":
        raise ApiError(
            "조리가 시작된 주문은 취소할 수 없습니다.",
            409
        )

    now = now_kst()

    count, _ = execute("""
        UPDATE orders
        SET cancelled_at = %s,
            cancelled_by = %s,
            updated_at = %s
        WHERE id = %s
          AND status = '접수'
          AND cancelled_at IS NULL
    """, (
        now,
        cancelled_by,
        now,
        order_id
    ))

    if count != 1:
        raise ApiError("주문 상태가 이미 변경되었습니다.", 409)

    get_db().commit()

    return jsonify({
        "message": "주문이 취소되었습니다.",
        "order_id": order_id,
        "status": "주문 취소",
        "cancelled_by": cancelled_by
    })


# =====================================
# 손님 주문 취소
# =====================================

@app.route(
    "/api/orders/<int:order_id>/cancel",
    methods=["POST"]
)
def customer_cancel(order_id):

    get_json_data()

    return cancel_order(order_id, "손님")


# =====================================
# 운영자 주문 취소
# =====================================

@app.route(
    "/api/admin/orders/<int:order_id>/cancel",
    methods=["POST"]
)
def admin_cancel(order_id):

    get_json_data()

    return cancel_order(order_id, "운영자")


# =====================================
# 주문 상태 변경
# =====================================

@app.route(
    "/api/admin/orders/<int:order_id>/status",
    methods=["PATCH"]
)
def change_order_status(order_id):

    data = get_json_data()

    new_status = data.get("status")

    if new_status not in ["조리 중", "완료"]:
        raise ApiError("주문 상태를 확인해주세요.")

    previous_status = {
        "조리 중": "접수",
        "완료": "조리 중"
    }

    count, _ = execute("""
        UPDATE orders
        SET status = %s,
            updated_at = %s
        WHERE id = %s
          AND status = %s
          AND cancelled_at IS NULL
    """, (
        new_status,
        now_kst(),
        order_id,
        previous_status[new_status]
    ))

    if count != 1:
        raise ApiError(
            "이미 취소되었거나 상태가 변경된 주문입니다.",
            409
        )

    get_db().commit()

    return jsonify({
        "message": "주문 상태가 변경되었습니다.",
        "status": new_status
    })


# =====================================
# 음식 수령 확인
# =====================================

@app.route(
    "/api/admin/orders/<int:order_id>/pickup",
    methods=["POST"]
)
def confirm_pickup(order_id):

    data = get_json_data()

    code = data.get("pickup_code", "")

    if (
        not isinstance(code, str)
        or not re.fullmatch(r"[0-9]{6}", code)
    ):
        raise ApiError("6자리 확인코드를 입력해주세요.")

    pickup = fetch_one("""
        SELECT
            p.pickup_code,
            p.picked_up_at,
            o.status,
            o.cancelled_at
        FROM order_pickups p
        JOIN orders o ON p.order_id = o.id
        WHERE p.order_id = %s
        FOR UPDATE
    """, (order_id,))

    if not pickup:
        raise ApiError("수령표가 없는 주문입니다.", 404)

    if pickup["cancelled_at"] is not None:
        raise ApiError("취소된 주문입니다.", 409)

    if pickup["picked_up_at"] is not None:
        raise ApiError("이미 수령한 주문입니다.", 409)

    if pickup["status"] != "완료":
        raise ApiError("조리가 완료되지 않았습니다.")

    if not hmac.compare_digest(
        pickup["pickup_code"],
        code
    ):
        raise ApiError("수령코드가 일치하지 않습니다.")

    count, _ = execute("""
        UPDATE order_pickups
        SET picked_up_at = %s
        WHERE order_id = %s
          AND picked_up_at IS NULL
    """, (
        now_kst(),
        order_id
    ))

    if count != 1:
        raise ApiError("이미 수령된 주문입니다.", 409)

    get_db().commit()

    return jsonify({
        "message": "음식 전달이 완료되었습니다."
    })


# =====================================
# 판매량 분석
# =====================================

@app.route("/api/admin/sales")
def get_sales():

    start, end = get_date_range()

    sales = fetch_all("""
        SELECT
            m.id,
            m.name,
            m.emoji,
            SUM(oi.quantity) AS quantity,
            SUM(oi.quantity * oi.unit_price) AS amount

        FROM order_items oi

        JOIN orders o
            ON oi.order_id = o.id

        JOIN menus m
            ON oi.menu_id = m.id

        WHERE o.created_at >= %s
          AND o.created_at < %s
          AND o.status = '완료'
          AND o.cancelled_at IS NULL

        GROUP BY m.id, m.name, m.emoji
        ORDER BY quantity DESC, m.id ASC
    """, (start, end))

    completed = fetch_one("""
        SELECT COUNT(*) AS cnt
        FROM orders
        WHERE created_at >= %s
          AND created_at < %s
          AND status = '완료'
          AND cancelled_at IS NULL
    """, (start, end))

    cancelled = fetch_one("""
        SELECT COUNT(*) AS cnt
        FROM orders
        WHERE created_at >= %s
          AND created_at < %s
          AND cancelled_at IS NOT NULL
    """, (start, end))

    for item in sales:
        item["quantity"] = int(item["quantity"])
        item["amount"] = int(item["amount"])

    return jsonify({
        "sales": sales,
        "completed_count": completed["cnt"],
        "cancelled_count": cancelled["cnt"],
        "total_quantity": sum(
            item["quantity"] for item in sales
        ),
        "total_amount": sum(
            item["amount"] for item in sales
        )
    })


# =====================================
# 서버 상태 확인
# =====================================

@app.route("/health")
@app.route("/api/health")
def health():

    fetch_one("SELECT 1 AS connected")

    return jsonify({
        "status": "OK",
        "database": "MySQL connected",
        "time": now_kst()
    })


# =====================================
# 서버 실행
# =====================================


from qr_demo import register_qr_demo

register_qr_demo(
    app,
    fetch_one,
    is_order_owner
)

if __name__ == "__main__":

    with app.app_context():
        init_db()

    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False
    )