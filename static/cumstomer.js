let menus = [];
let cart = {};
let currentOrderId = null;
let isSubmitting = false;

// 금액 표시
function formatPrice(price) {
    return Number(price).toLocaleString("ko-KR") + "원";
}

// 메뉴 불러오기
async function loadMenus() {
    try {
        const response = await fetch("/api/menus", {
            cache: "no-store"
        });

        if (!response.ok) {
            throw new Error("메뉴 조회 실패");
        }

        menus = await response.json();

        // 품절된 메뉴는 장바구니에서도 제거
        for (const id of Object.keys(cart)) {
            const menu = menus.find(m => m.id === Number(id));

            if (!menu || menu.sold_out) {
                delete cart[id];
            }
        }

        renderMenus();
        updateCart();

    } catch (error) {
        console.error(error);

        if (menus.length === 0) {
            document.getElementById("menuList").textContent =
                "메뉴를 불러올 수 없습니다.";
        }
    }
}

// 메뉴 출력
function renderMenus() {
    const menuList = document.getElementById("menuList");

    document.getElementById("menuCount").textContent =
        `총 ${menus.length}개`;

    menuList.innerHTML = "";

    menus.forEach(menu => {
        const quantity = cart[menu.id] || 0;

        const card = document.createElement("div");

        card.className =
            `menu-card ${menu.sold_out ? "sold-out" : ""}`;

        card.innerHTML = `
            <div class="menu-icon"></div>

            <div class="menu-info">
                <h3></h3>
                <p></p>
                <strong class="menu-price">
                    ${formatPrice(menu.price)}
                </strong>
            </div>

            ${menu.sold_out ? `
                <span class="sold-out-label">품절</span>
            ` : `
                <div class="quantity-control">
                    <button
                        onclick="changeQuantity(${menu.id}, -1)"
                        ${quantity === 0 ? "disabled" : ""}>
                        −
                    </button>

                    <span>${quantity}</span>

                    <button
                        class="plus-btn"
                        onclick="changeQuantity(${menu.id}, 1)">
                        +
                    </button>
                </div>
            `}
        `;

        card.querySelector(".menu-icon").textContent =
            menu.emoji || "🍽️";

        card.querySelector("h3").textContent = menu.name;
        card.querySelector("p").textContent =
            menu.description || "";

        menuList.appendChild(card);
    });
}

// 수량 변경
function changeQuantity(id, change) {
    if (isSubmitting) return;

    const menu = menus.find(m => m.id === id);

    if (!menu || menu.sold_out) {
        alert("품절된 메뉴입니다.");
        return;
    }

    const quantity = (cart[id] || 0) + change;

    if (quantity > 99) {
        alert("메뉴별 최대 주문 수량은 99개입니다.");
        return;
    }

    if (quantity <= 0) {
        delete cart[id];
    } else {
        cart[id] = quantity;
    }

    renderMenus();
    updateCart();
}

// 장바구니 및 총금액 계산
function updateCart() {
    const cartList = document.getElementById("cartList");

    let totalPrice = 0;
    let totalCount = 0;

    cartList.innerHTML = "";

    menus.forEach(menu => {
        const quantity = cart[menu.id] || 0;

        if (quantity > 0 && !menu.sold_out) {
            const price = menu.price * quantity;

            totalPrice += price;
            totalCount += quantity;

            const row = document.createElement("div");
            row.className = "cart-item";

            const name = document.createElement("span");
            name.textContent = `${menu.name} × ${quantity}`;

            const amount = document.createElement("strong");
            amount.textContent = formatPrice(price);

            row.append(name, amount);
            cartList.appendChild(row);
        }
    });

    if (totalCount === 0) {
        cartList.innerHTML = `
            <p class="empty-message">
                선택한 메뉴가 없습니다.
            </p>
        `;
    }

    document.getElementById("totalPrice").textContent =
        formatPrice(totalPrice);

    document.getElementById("footerPrice").textContent =
        formatPrice(totalPrice);

    document.getElementById("cartCount").textContent =
        `총 ${totalCount}개`;

    document.getElementById("orderBtn").disabled =
        totalCount === 0 || isSubmitting;
}

// 모바일 주문 등록
async function submitOrder() {
    if (isSubmitting) return;

    const items = Object.entries(cart).map(([id, quantity]) => ({
        menu_id: Number(id),
        quantity: quantity
    }));

    if (items.length === 0) {
        alert("메뉴를 선택해주세요.");
        return;
    }

    if (!confirm("선택한 메뉴를 주문하시겠습니까?")) {
        return;
    }

    isSubmitting = true;

    const orderBtn = document.getElementById("orderBtn");

    orderBtn.disabled = true;
    orderBtn.textContent = "주문 접수 중...";

    try {
        const response = await fetch("/api/orders", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                order_type: "모바일",
                items: items
            })
        });

        const data = await response.json();

        if (!response.ok) {
            alert(data.error || "주문에 실패했습니다.");
            await loadMenus();
            return;
        }

        currentOrderId = data.order_id;

        document.getElementById("newOrderNumber").textContent =
            "#" + currentOrderId;

        document.getElementById("orderNumber").value =
            currentOrderId;

        cart = {};

        renderMenus();
        updateCart();

        document.getElementById("orderModal").showModal();

        try {
            localStorage.setItem("lastOrderId", currentOrderId);
        } catch (error) {
            console.warn("주문번호 저장 실패", error);
        }

    } catch (error) {
        console.error(error);
        alert("주문 결과를 확인할 수 없습니다. 재주문 전 운영자에게 확인해주세요.");

    } finally {
        isSubmitting = false;
        orderBtn.textContent = "주문하기";
        updateCart();
    }
}

// 주문 완료 팝업 닫기
function closeModal() {
    document.getElementById("orderModal").close();
    showTab("status");
}

// 탭 전환
function showTab(tab) {
    const isMenu = tab === "menu";

    document.getElementById("menuSection").hidden = !isMenu;
    document.getElementById("statusSection").hidden = isMenu;
    document.getElementById("orderFooter").hidden = !isMenu;

    document.getElementById("menuTab")
        .classList.toggle("active", isMenu);

    document.getElementById("statusTab")
        .classList.toggle("active", !isMenu);

    if (isMenu) {
        loadMenus();
    } else if (document.getElementById("orderNumber").value) {
        checkOrder();
    }

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });
}

// 주문번호 조회
async function checkOrder(auto = false) {
    const input = document.getElementById("orderNumber");
    const orderId = Number(input.value);

    if (!Number.isInteger(orderId) || orderId <= 0) {
        if (!auto) alert("올바른 주문번호를 입력해주세요.");
        return;
    }

    currentOrderId = orderId;

    try {
        const response = await fetch(`/api/orders/${orderId}`, {
            cache: "no-store"
        });

        const order = await response.json();

        if (currentOrderId !== orderId) return;

        if (!response.ok) {
            document.getElementById("orderResult").textContent =
                order.error || "주문을 찾을 수 없습니다.";

            document.getElementById("orderProgress").hidden = true;
            document.getElementById("orderDetail").innerHTML = "";

            currentOrderId = null;
            return;
        }

        renderOrderStatus(order);

    } catch (error) {
        console.error(error);

        document.getElementById("orderResult").textContent =
            "주문 상태를 불러올 수 없습니다.";
    }
}

// 주문 상태 표시
function renderOrderStatus(order) {
    const messages = {
        "접수": "주문이 정상적으로 접수되었습니다.",
        "조리 중": "맛있는 음식을 준비하고 있습니다.",
        "완료": "음식이 준비되었습니다. 수령해주세요!"
    };

    const statusIndex = {
        "접수": 1,
        "조리 중": 2,
        "완료": 3
    };

    const result = document.getElementById("orderResult");

    result.innerHTML = `
        <strong>주문번호 #${Number(order.id)}</strong>
        <h2></h2>
        <p></p>
    `;

    result.querySelector("h2").textContent = order.status;
    result.querySelector("p").textContent =
        messages[order.status] || "";

    document.getElementById("orderProgress").hidden = false;

    const currentStep = statusIndex[order.status];

    for (let i = 1; i <= 3; i++) {
        const step = document.getElementById(`step${i}`);

        step.classList.remove("active", "completed");

        if (i < currentStep || currentStep === 3) {
            step.classList.add("completed");
        } else if (i === currentStep) {
            step.classList.add("active");
        }
    }

    const detail = document.getElementById("orderDetail");

    detail.innerHTML = "<h2>주문 상세</h2>";

    order.items.forEach(item => {
        const row = document.createElement("div");
        row.className = "cart-item";

        const name = document.createElement("span");
        name.textContent = `${item.name} × ${item.quantity}`;

        const price = document.createElement("strong");
        price.textContent =
            formatPrice(item.unit_price * item.quantity);

        row.append(name, price);
        detail.appendChild(row);
    });

    const total = document.createElement("div");
    total.className = "cart-total";

    total.innerHTML = `
        <span>총 주문 금액</span>
        <strong>${formatPrice(order.total_price)}</strong>
    `;

    detail.appendChild(total);
}

// 페이지 초기 실행
document.addEventListener("DOMContentLoaded", () => {
    loadMenus();

    try {
        const lastOrderId = localStorage.getItem("lastOrderId");

        if (lastOrderId) {
            document.getElementById("orderNumber").value =
                lastOrderId;
        }
    } catch (error) {
        console.warn(error);
    }

    document.getElementById("orderNumber")
        .addEventListener("keydown", event => {
            if (event.key === "Enter") {
                checkOrder();
            }
        });

    document.getElementById("orderNumber")
        .addEventListener("input", () => {
            currentOrderId = null;
            document.getElementById("orderResult").textContent = "";
            document.getElementById("orderDetail").innerHTML = "";
            document.getElementById("orderProgress").hidden = true;
        });

    // 5초마다 자동 갱신
    setInterval(() => {
        if (document.hidden) return;

        if (!document.getElementById("menuSection").hidden) {
            loadMenus();
        }

        if (
            !document.getElementById("statusSection").hidden &&
            currentOrderId
        ) {
            checkOrder(true);
        }

    }, 5000);
});