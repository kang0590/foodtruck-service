from flask import (
    Flask, render_template, request,
    jsonify, g, Response
)
import pymysql
import os
import hmac
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

app = Flask(__name__)

# ==============================
# AWS RDS MySQL 연결 설정
# ==============================

DB_HOST = os.environ["DB_HOST"]
DB_USER = os.environ["DB_USER"]
DB_PASSWORD = os.environ["DB_PASSWORD"]
DB_NAME = os.environ.get("DB_NAME", "foodtruck")
DB_PORT = int(os.environ.get("DB_PORT", "3306"))

ADMIN_ID = "admin"
ADMIN_PASSWORD = os.environ["ADMIN_PASSWORD"]

KST = ZoneInfo("Asia/Seoul")


def now_kst():
    return datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S")


def today_kst():
    return datetime.now(KST).strftime("%Y-%m-%d")


# ==============================
# RDS 데이터베이스 연결
# ==============================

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


# ==============================
# RDS 테이블 자동 생성
# ==============================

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
                sold_out BOOLEAN NOT NULL DEFAULT FALSE
            ) ENGINE=InnoDB
            DEFAULT CHARSET=utf8mb4
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS orders (
                id INT AUTO_INCREMENT PRIMARY KEY,
                order_type ENUM('모바일', '현장') NOT NULL,
                status ENUM('접수', '조리 중', '완료')
                    NOT NULL DEFAULT '접수',
                total_price INT NOT NULL,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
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

        default_menus = [
            (
                1, "불고기버거", 6000,
                "달콤한 불고기 소스와 두툼한 패티", "🍔"
            ),
            (
                2, "치즈버거", 5500,
                "고소한 치즈와 육즙 가득한 패티", "🧀"
            ),
            (
                3, "감자튀김", 3000,
                "바삭하고 고소한 감자튀김", "🍟"
            ),
            (
                4, "콜라", 2000,
                "시원하고 청량한 탄산음료", "🥤"
            )
        ]

        cursor.executemany("""
            INSERT INTO menus
            (id, name, price, description, emoji)
            VALUES (%s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE id = id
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
                    "WWW-Authenticate": 'Basic realm="FoodTruck Admin"'
                }
            )


# ==============================
# 화면 연결
# ==============================

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/admin")
def admin():
    return render_template("admin.html")


# ==============================
# 메뉴 조회
# ==============================

@app.route("/api/menus")
def get_menus():
    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            SELECT *
            FROM menus
            ORDER BY id ASC
        """)

        menus = cursor.fetchall()

    for menu in menus:
        menu["sold_out"] = bool(menu["sold_out"])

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
            "error": "잘못된 품절 상태입니다."
        }), 400

    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            SELECT id FROM menus
            WHERE id = %s
            FOR UPDATE
        """, (menu_id,))

        if not cursor.fetchone():
            db.rollback()

            return jsonify({
                "error": "존재하지 않는 메뉴입니다."
            }), 404

        cursor.execute("""
            UPDATE menus
            SET sold_out = %s
            WHERE id = %s
        """, (int(sold_out), menu_id))

    db.commit()

    return jsonify({
        "message": "메뉴 상태가 변경되었습니다.",
        "sold_out": sold_out
    })


# ==============================
# 주문 생성
# ==============================

def create_order(order_type):
    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    items = data.get("items")

    if not isinstance(items, list) or not items:
        return jsonify({
            "error": "메뉴를 선택해주세요."
        }), 400

    if len(items) > 5:
        return jsonify({
            "error": "메뉴 종류가 너무 많습니다."
        }), 400

    db = get_db()

    try:
        total_price = 0
        order_items = []
        selected = {}

        for item in items:
            if not isinstance(item, dict):
                raise ValueError("잘못된 주문 정보입니다.")

            menu_id = item.get("menu_id")
            quantity = item.get("quantity")

            if (
                type(menu_id) is not int
                or not 1 <= menu_id <= 2147483647
            ):
                raise ValueError("잘못된 메뉴 번호입니다.")

            if (
                type(quantity) is not int
                or not 1 <= quantity <= 99
            ):
                raise ValueError("수량은 1~99개여야 합니다.")

            if menu_id in selected:
                raise ValueError("중복된 메뉴입니다.")

            selected[menu_id] = quantity

        with db.cursor() as cursor:

            # 동시 주문과 품절 변경 충돌 방지
            for menu_id in sorted(selected):
                quantity = selected[menu_id]

                cursor.execute("""
                    SELECT *
                    FROM menus
                    WHERE id = %s
                    FOR UPDATE
                """, (menu_id,))

                menu = cursor.fetchone()

                if not menu:
                    raise ValueError("존재하지 않는 메뉴입니다.")

                if menu["sold_out"]:
                    raise ValueError(
                        f'{menu["name"]} 메뉴는 품절입니다.'
                    )

                price = menu["price"]

                total_price += price * quantity

                order_items.append((
                    menu_id,
                    quantity,
                    price
                ))

            current_time = now_kst()

            cursor.execute("""
                INSERT INTO orders
                (
                    order_type,
                    status,
                    total_price,
                    created_at,
                    updated_at
                )
                VALUES (%s, %s, %s, %s, %s)
            """, (
                order_type,
                "접수",
                total_price,
                current_time,
                current_time
            ))

            order_id = cursor.lastrowid

            for menu_id, quantity, price in order_items:
                cursor.execute("""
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

    except pymysql.MySQLError:
        db.rollback()
        app.logger.exception("주문 저장 실패")

        return jsonify({
            "error": "주문 저장에 실패했습니다."
        }), 500


# ==============================
# 모바일 주문
# ==============================

@app.route("/api/orders", methods=["POST"])
def mobile_order():
    return create_order("모바일")


# ==============================
# 현장 주문
# ==============================

@app.route("/api/admin/orders", methods=["POST"])
def offline_order():
    return create_order("현장")


# ==============================
# 주문 상세 조회
# ==============================

def get_order_detail(order):
    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            SELECT
                menus.name,
                menus.emoji,
                order_items.quantity,
                order_items.unit_price
            FROM order_items
            JOIN menus
                ON order_items.menu_id = menus.id
            WHERE order_items.order_id = %s
            ORDER BY order_items.id ASC
        """, (order["id"],))

        order["items"] = cursor.fetchall()

    order["created_at"] = order["created_at"].strftime(
        "%Y-%m-%d %H:%M:%S"
    )

    order["updated_at"] = order["updated_at"].strftime(
        "%Y-%m-%d %H:%M:%S"
    )

    return order


# ==============================
# 손님 주문번호 조회
# ==============================

@app.route("/api/orders/<int:order_id>")
def get_order(order_id):
    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            SELECT *
            FROM orders
            WHERE id = %s
        """, (order_id,))

        order = cursor.fetchone()

    if not order:
        return jsonify({
            "error": "해당 주문번호가 없습니다."
        }), 404

    return jsonify(get_order_detail(order))


# ==============================
# 날짜별 주문 내역 조회
# ==============================

@app.route("/api/admin/orders", methods=["GET"])
def get_admin_orders():
    date = request.args.get("date", today_kst())

    try:
        start_date = datetime.strptime(date, "%Y-%m-%d")
        end_date = start_date + timedelta(days=1)

    except (ValueError, OverflowError):
        return jsonify({
            "error": "잘못된 날짜입니다."
        }), 400

    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            SELECT *
            FROM orders
            WHERE created_at >= %s
            AND created_at < %s
            ORDER BY id ASC
        """, (start_date, end_date))

        orders = cursor.fetchall()

    return jsonify([
        get_order_detail(order)
        for order in orders
    ])


# ==============================
# 주문 상태 변경
# ==============================

@app.route(
    "/api/admin/orders/<int:order_id>/status",
    methods=["PATCH"]
)
def change_order_status(order_id):
    data = request.get_json(silent=True)

    if not isinstance(data, dict):
        return jsonify({
            "error": "잘못된 요청입니다."
        }), 400

    new_status = data.get("status")

    if new_status not in ["조리 중", "완료"]:
        return jsonify({
            "error": "잘못된 주문 상태입니다."
        }), 400

    previous_status = {
        "조리 중": "접수",
        "완료": "조리 중"
    }

    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("""
            UPDATE orders
            SET status = %s,
                updated_at = %s
            WHERE id = %s
            AND status = %s
        """, (
            new_status,
            now_kst(),
            order_id,
            previous_status[new_status]
        ))

        if cursor.rowcount == 0:
            db.rollback()

            return jsonify({
                "error": "주문 상태를 변경할 수 없습니다."
            }), 409

    db.commit()

    return jsonify({
        "message": "주문 상태가 변경되었습니다.",
        "order_id": order_id,
        "status": new_status
    })


# ==============================
# 서버 및 데이터베이스 상태 확인
# ==============================

@app.route("/health")
@app.route("/api/health")
def health():
    db = get_db()

    with db.cursor() as cursor:
        cursor.execute("SELECT 1")
        cursor.fetchone()

    return jsonify({
        "status": "OK",
        "database": "MySQL connected",
        "time": now_kst()
    })


@app.errorhandler(pymysql.MySQLError)
def database_error(error):
    app.logger.exception("MySQL 연결 또는 처리 오류")

    return jsonify({
        "error": "데이터베이스 처리에 실패했습니다."
    }), 503


# ==============================
# 서버 실행
# ==============================

if __name__ == "__main__":
    with app.app_context():
        init_db()

    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False
    )