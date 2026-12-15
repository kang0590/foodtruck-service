let adminMenus = [];
let adminOrders = [];
let offlineCart = {};
let offlineSubmitting = false;
let activeAdminTab = "orders";
let toastTimer;
let refreshVersion = 0;
let historyVersion = 0;

// 금액 표시
function formatPrice(price) {
    return Number(price).toLocaleString("ko-KR") + "원";
}

// HTML 특수문자 처리
function escapeHTML(value) {
    const div = document.createElement("div");
    div.textContent = String(value ?? "");
    return div.innerHTML;
}

// 한국 날짜 가져오기
function getToday() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());

    const date = Object.fromEntries(
        parts.map(part => [part.type, part.value])
    );

    return `${date.year}-${date.month}-${date.day}`;
}

// 현재 시간 표시
function updateClock() {
    document.getElementById("currentTime").textContent =
        new Date().toLocaleString("ko-KR", {
            timeZone: "Asia/Seoul"
        });
}

// 알림 메시지
function showToast(message) {
    const toast = document.getElementById("toast");

    toast.textContent = message;
    toast.hidden = false;

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        toast.hidden = true;
    }, 3000);
}

// API 요청 공통 처리
async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
        cache: "no-store",
        ...options
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "요청에 실패했습니다.");
    }

    return data;
}

// 관리자 데이터 불러오기
async function loadAdminData() {
    const version = ++refreshVersion;

    try {
        const [menus, orders] = await Promise.all([
            apiRequest("/api/menus"),
            apiRequest(`/api/admin/orders?date=${getToday()}`)
        ]);

        if (version !== refreshVersion) return;

        adminMenus = menus;

        adminOrders = orders.sort((a, b) => a.id - b.id);

        // 품절된 메뉴 장바구니 제거
        for (const id of Object.keys(offlineCart)) {
            const menu = adminMenus.find(m => m.id === Number(id));

            if (!menu || menu.sold_out) {
                delete offlineCart[id];
            }
        }

        updateDashboard();
        renderOrders();
        renderOfflineMenus();
        updateOfflineCart();
        renderAdminMenus();

        document.querySelector(".live-badge").textContent = "● LIVE";

    } catch (error) {
        console.error(error);

        document.querySelector(".live-badge").textContent =
            "연결 확인 필요";

        showToast("서버 데이터를 불러오지 못했습니다.");
    }
}

// 대시보드 주문 건수
function updateDashboard() {
    const waiting = adminOrders.filter(
        order => order.status === "접수"
    ).length;

    const cooking = adminOrders.filter(
        order => order.status === "조리 중"
    ).length;

    const completed = adminOrders.filter(
        order => order.status === "완료"
    ).length;

    document.getElementById("totalOrders").textContent =
        adminOrders.length + "건";

    document.getElementById("waitingOrders").textContent =
        waiting + "건";

    document.getElementById("cookingOrders").textContent =
        cooking + "건";

    document.getElementById("completedOrders").textContent =
        completed + "건";
}

// 상태별 CSS 클래스
function getStatusClass(status) {
    if (status === "접수") return "waiting";
    if (status === "조리 중") return "cooking";
    if (status === "완료") return "complete";

    return "";
}

// 주문 목록 출력
function renderOrders() {
    const orderList = document.getElementById("orderList");

    if (adminOrders.length === 0) {
        orderList.innerHTML = `
            <p class="empty-message">
                오늘 접수된 주문이 없습니다.
            </p>
        `;
        return;
    }

    orderList.innerHTML = adminOrders.map(order => {
        const statusClass = getStatusClass(order.status);

        const typeClass =
            order.order_type === "모바일" ? "mobile" : "offline";

        const items = order.items.map(item => `
            <p>
                ${escapeHTML(item.name)} × ${Number(item.quantity)}
            </p>
        `).join("");

        let actionButton = "";

        if (order.status === "접수") {
            actionButton = `
                <button class="cooking-btn"
                    onclick="changeOrderStatus(${Number(order.id)}, '조리 중', this)">
                    조리 시작
                </button>
            `;
        } else if (order.status === "조리 중") {
            actionButton = `
                <button class="complete-btn"
                    onclick="changeOrderStatus(${Number(order.id)}, '완료', this)">
                    조리 완료
                </button>
            `;
        } else {
            actionButton = `
                <div class="completed-text">
                    ✓ 조리 완료
                </div>
            `;
        }

        return `
            <div class="order-card ${statusClass}">

                <div class="order-card-header">
                    <h3>#${Number(order.id)}</h3>

                    <span class="badge ${typeClass}">
                        ${escapeHTML(order.order_type)}
                    </span>

                    <span class="badge ${statusClass}">
                        ${escapeHTML(order.status)}
                    </span>
                </div>

                <div class="order-time">
                    ${escapeHTML(order.created_at)}
                </div>

                <div class="order-items">
                    ${items}
                </div>

                <div class="order-card-total">
                    <span>주문 금액</span>
                    <strong>${formatPrice(order.total_price)}</strong>
                </div>

                <div class="order-actions">
                    ${actionButton}
                </div>

            </div>
        `;
    }).join("");
}

// 주문 상태 변경
async function changeOrderStatus(orderId, status, button) {
    button.disabled = true;

    try {
        await apiRequest(`/api/admin/orders/${orderId}/status`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                status: status
            })
        });

        showToast(`#${orderId} 주문이 ${status} 상태로 변경되었습니다.`);

        await loadAdminData();

    } catch (error) {
        showToast(error.message);
        button.disabled = false;
    }
}

// 운영자 탭 변경
function showAdminTab(tab, button) {
    activeAdminTab = tab;

    const sections = [
        "orders",
        "offline",
        "menus",
        "history"
    ];

    sections.forEach(section => {
        document.getElementById(section + "Section").hidden =
            section !== tab;
    });

    document.querySelectorAll(".admin-tab").forEach(btn => {
        btn.classList.remove("active");
    });

    button.classList.add("active");

    if (tab === "history") {
        loadHistory();
    } else {
        loadAdminData();
    }
}

// 현장 주문 메뉴 표시
function renderOfflineMenus() {
    const menuList = document.getElementById("offlineMenuList");

    menuList.innerHTML = adminMenus.map(menu => {
        const quantity = offlineCart[menu.id] || 0;

        return `
            <div class="menu-card ${menu.sold_out ? "sold-out" : ""}">

                <div class="menu-icon">
                    ${escapeHTML(menu.emoji || "🍽️")}
                </div>

                <div class="menu-info">
                    <h3>${escapeHTML(menu.name)}</h3>
                    <p>${escapeHTML(menu.description)}</p>

                    <strong class="menu-price">
                        ${formatPrice(menu.price)}
                    </strong>
                </div>

                ${menu.sold_out ? `
                    <span class="sold-out-label">품절</span>
                ` : `
                    <div class="quantity-control">

                        <button
                            onclick="changeOfflineQuantity(${Number(menu.id)}, -1)"
                            ${quantity === 0 ? "disabled" : ""}>
                            −
                        </button>

                        <span>${quantity}</span>

                        <button class="plus-btn"
                            onclick="changeOfflineQuantity(${Number(menu.id)}, 1)">
                            +
                        </button>

                    </div>
                `}

            </div>
        `;
    }).join("");
}

// 현장 주문 수량 변경
function changeOfflineQuantity(id, change) {
    if (offlineSubmitting) return;

    const menu = adminMenus.find(m => m.id === id);

    if (!menu || menu.sold_out) {
        showToast("품절된 메뉴입니다.");
        return;
    }

    const quantity = (offlineCart[id] || 0) + change;

    if (quantity > 99) {
        showToast("최대 99개까지 주문할 수 있습니다.");
        return;
    }

    if (quantity <= 0) {
        delete offlineCart[id];
    } else {
        offlineCart[id] = quantity;
    }

    renderOfflineMenus();
    updateOfflineCart();
}

// 현장 장바구니 계산
function updateOfflineCart() {
    const cartList = document.getElementById("offlineCartList");

    let totalPrice = 0;
    let html = "";

    adminMenus.forEach(menu => {
        const quantity = offlineCart[menu.id] || 0;

        if (quantity > 0 && !menu.sold_out) {
            const price = menu.price * quantity;

            totalPrice += price;

            html += `
                <div class="cart-item">
                    <span>
                        ${escapeHTML(menu.name)} × ${quantity}
                    </span>
                    <strong>${formatPrice(price)}</strong>
                </div>
            `;
        }
    });

    cartList.innerHTML = html || `
        <p class="empty-message">
            선택한 메뉴가 없습니다.
        </p>
    `;

    document.getElementById("offlineTotalPrice").textContent =
        formatPrice(totalPrice);

    document.getElementById("offlineOrderBtn").disabled =
        Object.keys(offlineCart).length === 0 || offlineSubmitting;
}

// 현장 주문 등록
async function submitOfflineOrder() {
    if (offlineSubmitting) return;

    const items = Object.entries(offlineCart).map(([id, quantity]) => ({
        menu_id: Number(id),
        quantity: quantity
    }));

    if (items.length === 0) {
        showToast("메뉴를 선택해주세요.");
        return;
    }

    if (!confirm("현장 주문을 등록하시겠습니까?")) {
        return;
    }

    offlineSubmitting = true;

    const button = document.getElementById("offlineOrderBtn");

    button.disabled = true;
    button.textContent = "등록 중...";

    try {
        const data = await apiRequest("/api/admin/orders", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                order_type: "현장",
                items: items
            })
        });

        alert(`현장 주문 등록 완료!\n주문번호 #${data.order_id}`);

        offlineCart = {};

        await loadAdminData();

        showAdminTab(
            "orders",
            document.querySelector(".admin-tab")
        );

    } catch (error) {
        alert(error.message);
        await loadAdminData();

    } finally {
        offlineSubmitting = false;
        button.textContent = "현장 주문 등록";

        updateOfflineCart();
    }
}

// 메뉴 관리 화면 표시
function renderAdminMenus() {
    const menuList = document.getElementById("adminMenuList");

    menuList.innerHTML = adminMenus.map(menu => `
        <div class="admin-menu-item">

            <div class="menu-icon">
                ${escapeHTML(menu.emoji || "🍽️")}
            </div>

            <div class="menu-info">
                <h3>${escapeHTML(menu.name)}</h3>

                <strong class="menu-price">
                    ${formatPrice(menu.price)}
                </strong>
            </div>

            <span class="badge ${menu.sold_out ? "waiting" : "complete"}">
                ${menu.sold_out ? "품절" : "판매 중"}
            </span>

            <button
                class="${menu.sold_out ? "available-btn" : "soldout-btn"}"
                onclick="toggleSoldOut(${Number(menu.id)}, ${!menu.sold_out}, this)">

                ${menu.sold_out ? "품절 해제" : "품절 처리"}

            </button>

        </div>
    `).join("");
}

// 품절 처리 및 해제
async function toggleSoldOut(menuId, soldOut, button) {
    const menu = adminMenus.find(m => m.id === menuId);

    if (!menu) return;

    const action = soldOut ? "품절 처리" : "품절 해제";

    if (!confirm(`${menu.name} 메뉴를 ${action}하시겠습니까?`)) {
        return;
    }

    button.disabled = true;

    try {
        await apiRequest(`/api/admin/menus/${menuId}/sold-out`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                sold_out: soldOut
            })
        });

        showToast(`${menu.name} ${action} 완료`);

        await loadAdminData();

    } catch (error) {
        showToast(error.message);
        button.disabled = false;
    }
}

// 날짜별 주문 내역 조회
async function loadHistory() {
    const date = document.getElementById("historyDate").value;

    if (!date) {
        showToast("날짜를 선택해주세요.");
        return;
    }

    const version = ++historyVersion;

    try {
        const orders = await apiRequest(
            `/api/admin/orders?date=${encodeURIComponent(date)}`
        );

        if (version !== historyVersion) return;

        orders.sort((a, b) => a.id - b.id);

        const table = document.getElementById("historyTable");

        const totalPrice = orders.reduce(
            (sum, order) => sum + Number(order.total_price),
            0
        );

        document.getElementById("historyCount").textContent =
            orders.length + "건";

        document.getElementById("historyTotal").textContent =
            formatPrice(totalPrice);

        if (orders.length === 0) {
            table.innerHTML = `
                <tr>
                    <td colspan="6">
                        해당 날짜의 주문 내역이 없습니다.
                    </td>
                </tr>
            `;
            return;
        }

        table.innerHTML = orders.map(order => {
            const items = order.items.map(item =>
                `${escapeHTML(item.name)} × ${Number(item.quantity)}`
            ).join("<br>");

            const statusClass = getStatusClass(order.status);

            const typeClass =
                order.order_type === "모바일" ? "mobile" : "offline";

            return `
                <tr>
                    <td>#${Number(order.id)}</td>

                    <td>${escapeHTML(order.created_at)}</td>

                    <td>
                        <span class="badge ${typeClass}">
                            ${escapeHTML(order.order_type)}
                        </span>
                    </td>

                    <td>${items}</td>

                    <td>${formatPrice(order.total_price)}</td>

                    <td>
                        <span class="badge ${statusClass}">
                            ${escapeHTML(order.status)}
                        </span>
                    </td>
                </tr>
            `;
        }).join("");

    } catch (error) {
        showToast(error.message);
    }
}

// 페이지 최초 실행
document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("historyDate").value = getToday();

    updateClock();
    loadAdminData();

    // 현재 시간 갱신
    setInterval(updateClock, 1000);

    // 5초마다 주문 상태 및 메뉴 갱신
    setInterval(() => {
        if (document.hidden) return;

        loadAdminData();

        if (activeAdminTab === "history") {
            loadHistory();
        }
    }, 5000);
});